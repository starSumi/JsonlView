"""Prepare bounded JSONL inputs outside the JsonlView extension."""

import argparse
import csv
import gzip
import hashlib
import json
import re
import shutil
import ssl
import subprocess
import sys
import tempfile
import zipfile
from contextlib import contextmanager
from itertools import islice
from pathlib import Path
from time import sleep
from urllib.error import HTTPError, URLError
from urllib.parse import quote
from urllib.request import urlopen


MAX_MIB = 96
MAX_BYTES = MAX_MIB * 1024 * 1024
MAX_LINE = 2 * 1024 * 1024
HF = "https://huggingface.co"
REPO = re.compile(r"[A-Za-z0-9][A-Za-z0-9_.-]*/[A-Za-z0-9][A-Za-z0-9_.-]*")


def reject_constant(value):
    raise ValueError(f"Invalid JSON constant: {value}")


def decode(data):
    return json.loads(data.decode("utf-8"), parse_constant=reject_constant)


def encode(value):
    return (json.dumps(value, ensure_ascii=False, allow_nan=False, separators=(",", ":")) + "\n").encode("utf-8")


def digest(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def bounded_copy(source, target):
    remaining = MAX_BYTES
    with target.open("xb") as output:
        while chunk := source.read(65536):
            remaining -= len(chunk)
            if remaining < 0:
                raise ValueError(f"Input exceeds {MAX_MIB} MiB")
            output.write(chunk)


def hub_repo(repo):
    if not REPO.fullmatch(repo):
        raise ValueError("Expected a Hugging Face dataset ID: owner/name")
    return repo


def fetch(repo, revision, remote, target):
    hub_repo(repo)
    if not re.fullmatch(r"[a-f0-9]{40}", revision):
        raise ValueError("Use a full Hugging Face commit SHA")
    parts = remote.split("/")
    if any(part in {"", ".", ".."} or "\\" in part or ':' in part for part in parts):
        raise ValueError("Expected a repository-relative filename")
    url = f"{HF}/datasets/{repo}/resolve/{revision}/{quote(remote, safe='/')}"
    for attempt in range(3):
        try:
            with urlopen(f"{url}?download=true", timeout=45) as response:
                length = response.headers.get("Content-Length")
                if length is not None and int(length) > MAX_BYTES:
                    raise ValueError(f"Input exceeds {MAX_MIB} MiB")
                if response.status != 200:
                    raise ValueError("Expected a complete Hub response")
                bounded_copy(response, target)
                if length is not None and target.stat().st_size != int(length):
                    raise ConnectionError("Incomplete Hub response")
            break
        except (HTTPError, URLError, TimeoutError, ConnectionError) as error:
            reason = error.reason if isinstance(error, URLError) else error
            retryable = (error.code in {429, 500, 502, 503, 504} if isinstance(error, HTTPError)
                         else isinstance(reason, (TimeoutError, ConnectionError)) or
                         isinstance(reason, ssl.SSLError) and "timed out" in str(reason).lower())
            if not retryable or attempt == 2:
                raise
            target.unlink(missing_ok=True)
            sleep(attempt + 1)
    return {"dataset": repo, "revision": revision, "path": remote, "url": url,
            "dataset_card": f"{HF}/datasets/{repo}/blob/{revision}/README.md"}


@contextmanager
def payload(path, work):
    if path.suffix == ".gz":
        target = work / Path(path.stem).name
        with gzip.open(path, "rb") as stream:
            bounded_copy(stream, target)
        yield target, "gzip"
    elif path.suffix == ".zst":
        try:
            from compression import zstd
        except ImportError:
            raise ValueError("Zstandard input requires Python 3.14 or newer") from None
        target = work / Path(path.stem).name
        with zstd.open(path, "rb") as stream:
            bounded_copy(stream, target)
        yield target, "zstd"
    elif path.suffix == ".zip":
        with zipfile.ZipFile(path) as archive:
            members = [entry for entry in archive.infolist() if not entry.is_dir()]
            if len(members) != 1:
                raise ValueError("ZIP must contain exactly one file")
            target = work / ("member" + Path(members[0].filename).suffix)
            with archive.open(members[0]) as stream:
                bounded_copy(stream, target)
        yield target, "zip"
    else:
        yield path, None


def validate_line(line):
    if len(line) > MAX_LINE:
        raise ValueError("Physical line exceeds 2 MiB")
    if not line.strip():
        raise ValueError("Blank physical line")
    decode(line)


def write_raw(path, output, limit):
    count = 0
    with path.open("rb") as stream, output.open("xb") as target:
        for _ in range(limit):
            line = stream.readline(MAX_LINE + 1)
            if not line:
                break
            validate_line(line)
            target.write(line)
            count += 1
    return count


def csv_value(text):
    if re.fullmatch(r"-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?|true|false", text):
        value = json.loads(text)
        return value if not isinstance(value, float) or abs(value) != float("inf") else text
    return text


def convert(path, output, kind, limit):
    if kind == "parquet":
        def literal(value):
            return "'" + value.as_posix().replace("'", "''") + "'"

        query = ("SET threads=1; SET preserve_insertion_order=true; "
                 f"COPY (SELECT * FROM read_parquet({literal(path)}) LIMIT {limit}) "
                 f"TO {literal(output)} (FORMAT JSON, ARRAY false);")
        init = path.parent / ".jlv-no-init"
        init.write_bytes(b"")
        result = subprocess.run(["duckdb", "-init", str(init), "-c", query],
                                capture_output=True, timeout=60, check=False)
        if result.returncode:
            diagnostic = result.stderr.decode("utf-8", errors="replace").splitlines()
            raise ValueError("DuckDB could not convert the Parquet file: " + (diagnostic[0][:300] if diagnostic else str(result.returncode)))
        return lint(output, emit=False)

    with output.open("xb") as target:
        if kind == "csv":
            with path.open(encoding="utf-8-sig", newline="") as stream:
                reader = csv.reader(stream, strict=True)
                headers = next(reader, [])
                if not headers or len(set(headers)) != len(headers) or not all(headers):
                    raise ValueError("CSV needs unique, nonempty headers")
                for row in islice(reader, limit):
                    target.write(encode({key: csv_value(value) for key, value in zip(headers, row, strict=True)}))
        elif kind == "array":
            values = decode(path.read_bytes())
            if not isinstance(values, list):
                raise ValueError("Expected a top-level JSON array")
            for value in values[:limit]:
                target.write(encode(value))
        else:
            raise ValueError(f"Unsupported format: {kind}")
    return lint(output, emit=False)


def lint(path, emit=True):
    if path.stat().st_size > MAX_BYTES:
        raise ValueError(f"File exceeds the {MAX_MIB} MiB inspection budget")
    rows = offset = 0
    with path.open("rb") as stream:
        while line := stream.readline(MAX_LINE + 1):
            try:
                validate_line(line)
            except ValueError as error:
                raise ValueError(f"Invalid record at line {rows + 1}, byte {offset}: {type(error).__name__}") from None
            rows += 1
            offset += len(line)
    if emit:
        print(json.dumps({"rows": rows, "bytes": offset, "sha256": digest(path)}))
    return rows


def prepare(source, kind, limit, stage, name, origin=None):
    if not re.fullmatch(r"[a-z0-9][a-z0-9._-]*\.(jsonl|ndjson)", name):
        raise ValueError("Expected a lowercase JSONL/NDJSON output filename")
    if not source.is_file() or source.stat().st_size > MAX_BYTES:
        raise ValueError(f"Expected a regular input file no larger than {MAX_MIB} MiB")
    input_hash = digest(source)
    output = stage / name
    with tempfile.TemporaryDirectory() as directory, payload(source, Path(directory)) as (data, compression):
        if kind == "parquet":
            parquet = Path(directory) / "input.parquet"
            if data != parquet:
                with data.open("rb") as stream:
                    bounded_copy(stream, parquet)
                data = parquet
        if kind == "jsonl":
            rows = write_raw(data, output, limit)
            method = "decompressed-jsonl-byte-prefix" if compression else "raw-jsonl-byte-prefix"
        else:
            rows = convert(data.resolve(), output.resolve(), kind, limit)
            method = "converted-jsonl"
    if not rows:
        raise ValueError("No records were produced")
    if digest(source) != input_hash:
        raise ValueError("Input changed during preparation")
    return {"source": origin or {"filename": source.name}, "source_sha256": input_hash,
            "format": kind, "compression": compression, "method": method, "rows": rows,
            "bytes": output.stat().st_size, "sha256": digest(output)}


def prepare_remote(recipe, stage):
    with tempfile.TemporaryDirectory() as directory:
        target = Path(directory) / ("source" + "".join(Path(recipe["path"]).suffixes))
        try:
            origin = fetch(recipe["repo"], recipe["revision"], recipe["path"], target)
        except OSError as error:
            raise ValueError(f'Hub download failed for {recipe["repo"]}: {error}') from None
        return prepare(target, recipe["format"], row_limit(recipe["limit"]), stage, recipe["name"], origin)


def row_limit(value):
    number = int(value)
    if not 1 <= number <= 10000:
        raise ValueError("Row limit must be between 1 and 10000")
    return number


def run(args):
    if args.command == "scout":
        with urlopen(f"{HF}/api/datasets/{hub_repo(args.repo)}", timeout=30) as response:
            body = response.read(4 * 1024 * 1024 + 1)
        if len(body) > 4 * 1024 * 1024:
            raise ValueError("Hub metadata exceeds 4 MiB")
        metadata = decode(body)
        print(json.dumps({"revision": metadata.get("sha"), "tags": metadata.get("tags", []),
                          "files": [item["rfilename"] for item in metadata.get("siblings", [])][:100]}, indent=2))
        return
    if args.command == "lint":
        lint(args.source)
        return
    if args.command == "cite":
        entry = decode(args.manifest.read_bytes())["files"][args.name]
        origin = entry["source"]
        label = (f'Hugging Face — {origin["dataset"]}, {origin["path"]} at {origin["revision"]}'
                 if "dataset" in origin else f'local file {origin["filename"]}')
        print(f'@copy {args.name}: {entry["rows"]} rows from {label}; method: {entry["method"]}; '
              f'SHA-256: {entry["sha256"]}.' + (f' {origin["dataset_card"]}' if "dataset_card" in origin else ""))
        return
    if args.command == "faults":
        lint(args.source, emit=False)
        with args.source.open("rb") as source, args.out.open("xb") as target:
            separator = b""
            if args.source.stat().st_size:
                source.seek(-1, 2)
                separator = b"" if source.read(1) == b"\n" else b"\n"
                source.seek(0)
            shutil.copyfileobj(source, target)
            target.write(separator + b'{"broken":\n' + encode({"synthetic": "x" * (1024 * 1024 + 1)}))
        return

    destination = args.out.absolute()
    if destination.exists() or destination.is_symlink():
        raise ValueError("Output directory already exists; choose a new directory")
    with tempfile.TemporaryDirectory(dir=destination.parent) as directory:
        stage = Path(directory) / "output"
        stage.mkdir()
        if args.command == "convert":
            entries = {args.name: prepare(args.source, args.format, row_limit(args.limit), stage, args.name)}
        else:
            recipes = [vars(args)] if args.command == "fetch" else decode(args.recipes.read_bytes())
            if not isinstance(recipes, list) or not 1 <= len(recipes) <= 16:
                raise ValueError("Provide between 1 and 16 recipes")
            entries = {}
            for recipe in recipes:
                name = recipe["name"]
                if name in entries:
                    raise ValueError("Duplicate output filename")
                entries[name] = prepare_remote(recipe, stage)
        (stage / "ATTRIBUTION.json").write_bytes(encode({"version": 1, "files": entries}))
        destination.mkdir()
        for file in stage.iterdir():
            file.rename(destination / file.name)
    print(destination)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    subcommands = parser.add_subparsers(dest="command", required=True)
    subcommands.add_parser("scout", help="List Hugging Face dataset files and commit").add_argument("repo")
    subcommands.add_parser("lint", help="Validate UTF-8 JSONL without printing records").add_argument("source", type=Path)
    citation = subcommands.add_parser("cite", help="Print an attribution line from the sidecar")
    citation.add_argument("manifest", type=Path)
    citation.add_argument("name")
    faults = subcommands.add_parser("faults", help="Write a separate synthetic Problems fixture")
    faults.add_argument("source", type=Path)
    faults.add_argument("out", type=Path)
    local = subcommands.add_parser("convert", help="Prepare a local file")
    local.add_argument("source", type=Path)
    remote = subcommands.add_parser("fetch", help="Download one public file at a pinned commit")
    for field in ("repo", "revision", "path"):
        remote.add_argument(field)
    batch = subcommands.add_parser("batch", help="Prepare a pinned recipe list")
    batch.add_argument("recipes", type=Path)
    for command in (local, remote, batch):
        command.add_argument("out", type=Path, help="New output directory")
    for command in (local, remote):
        command.add_argument("--format", choices=("jsonl", "csv", "array", "parquet"), required=True)
        command.add_argument("--limit", type=int, default=50)
        command.add_argument("--name", default="sample_demo.jsonl")
    try:
        run(parser.parse_args())
    except (OSError, ValueError, RuntimeError, KeyError, TypeError, csv.Error, zipfile.BadZipFile, subprocess.SubprocessError) as error:
        parser.exit(1, f"Intake failed: {error}\n")


if __name__ == "__main__":
    main()
