import gzip
import hashlib
import importlib.util
import io
import json
import subprocess
import sys
import tempfile
import unittest
import zipfile
from pathlib import Path
from unittest.mock import patch


ROOT = Path(__file__).resolve().parents[2]
CLI = ROOT / "scripts" / "jlv_intake.py"
SPEC = importlib.util.spec_from_file_location("jlv_intake", CLI)
INTAKE = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(INTAKE)


class IntakeTest(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)

    def cli(self, *args, ok=True):
        result = subprocess.run([sys.executable, str(CLI), *map(str, args)], capture_output=True, check=False)
        self.assertEqual(result.returncode, 0 if ok else 1, result.stderr)
        return result

    def test_raw_prefix_and_no_overwrite(self):
        source = self.root / "source.jsonl"
        original = '{"value":"é"}\r\n{"value":2}'.encode()
        source.write_bytes(original)
        output = self.root / "out"
        self.cli("convert", source, output, "--format", "jsonl", "--limit", 1)
        sample = (output / "sample_demo.jsonl").read_bytes()
        self.assertEqual(sample, original.splitlines(keepends=True)[0])
        record = json.loads((output / "ATTRIBUTION.json").read_bytes())["files"]["sample_demo.jsonl"]
        self.assertEqual(record["method"], "raw-jsonl-byte-prefix")
        self.assertEqual(record["source_sha256"], hashlib.sha256(original).hexdigest())
        self.assertEqual(record["sha256"], hashlib.sha256(sample).hexdigest())
        citation = self.cli("cite", output / "ATTRIBUTION.json", "sample_demo.jsonl").stdout
        self.assertTrue(citation.startswith(b"@copy sample_demo.jsonl"))
        self.assertIn(record["sha256"].encode(), citation)
        self.cli("convert", source, output, "--format", "jsonl", ok=False)
        self.assertEqual(source.read_bytes(), original)

    def test_fetch_retries_short_download_without_appending(self):
        target = self.root / "source.jsonl"
        short = io.BytesIO(b"bad")
        complete = io.BytesIO(b"valid")
        for response in (short, complete):
            response.status = 200
            response.headers = {"Content-Length": "5"}
        with patch.object(INTAKE, "urlopen", side_effect=[short, complete]) as request, \
                patch.object(INTAKE, "sleep"):
            INTAKE.fetch("owner/dataset", "0" * 40, "source.jsonl", target)
        self.assertEqual(request.call_count, 2)
        self.assertEqual(target.read_bytes(), b"valid")

    def test_conversion_and_archives(self):
        csv_source = self.root / "source.csv"
        csv_source.write_bytes(b'id,enabled,note\r\n2,true,"a\nb"\r\n')
        self.cli("convert", csv_source, self.root / "csv", "--format", "csv")
        self.assertEqual(json.loads((self.root / "csv/sample_demo.jsonl").read_bytes()),
                         {"id": 2, "enabled": True, "note": "a\nb"})
        gzip_source = self.root / "source.jsonl.gz"
        gzip_source.write_bytes(gzip.compress(b'{"ok":true}'))
        self.cli("convert", gzip_source, self.root / "gzip", "--format", "jsonl")
        self.assertEqual((self.root / "gzip/sample_demo.jsonl").read_bytes(), b'{"ok":true}')
        zip_source = self.root / "source.zip"
        with zipfile.ZipFile(zip_source, "w") as archive:
            archive.writestr("../outside.json", '[{"ok":true}]')
        self.cli("convert", zip_source, self.root / "zip", "--format", "array")
        self.assertFalse((self.root / "outside.json").exists())
        self.assertEqual((self.root / "zip/sample_demo.jsonl").read_bytes(), b'{"ok":true}\n')

    def test_failure_offset_and_separate_fault_fixture(self):
        source = self.root / "source.jsonl"
        source.write_bytes(b'{"ok":true}\r\n')
        faults = self.root / "faults.jsonl"
        self.cli("faults", source, faults)
        self.assertEqual(source.read_bytes(), b'{"ok":true}\r\n')
        self.assertGreater(len(faults.read_bytes().splitlines()[2]), 1024 * 1024)
        self.assertIn(b"line 2, byte 13", self.cli("lint", faults, ok=False).stderr)
        missing = self.root / "not-published"
        self.cli("convert", faults, missing, "--format", "jsonl", ok=False)
        self.assertFalse(missing.exists())

    def test_batch_preserves_distinct_methods_and_publishes_only_after_validation(self):
        output = self.root / "batch"
        recipes = self.root / "recipes.json"
        shared = {"repo": "owner/dataset", "revision": "0" * 40, "limit": 1}
        items = [
            {**shared, "path": "raw.jsonl", "name": "raw_demo.jsonl", "format": "jsonl"},
            {**shared, "path": "array.json", "name": "derived_demo.jsonl", "format": "array"},
        ]
        recipes.write_text(json.dumps(items), encoding="utf-8")
        args = INTAKE.argparse.Namespace(command="batch", recipes=recipes, out=output)

        def fake_fetch(repo, revision, remote, target):
            target.write_bytes(b'{"raw":true}\r\n' if remote == "raw.jsonl" else b'[{"derived":true}]')
            return {"dataset": repo, "revision": revision, "path": remote}

        with patch.object(INTAKE, "fetch", side_effect=fake_fetch):
            INTAKE.run(args)
            bad = self.root / "bad"
            items[1]["name"] = items[0]["name"]
            recipes.write_text(json.dumps(items), encoding="utf-8")
            args.out = bad
            with self.assertRaisesRegex(ValueError, "Duplicate output filename"):
                INTAKE.run(args)
        self.assertFalse(bad.exists())
        entries = json.loads((output / "ATTRIBUTION.json").read_bytes())["files"]
        self.assertEqual(entries["raw_demo.jsonl"]["method"], "raw-jsonl-byte-prefix")
        self.assertEqual(entries["derived_demo.jsonl"]["method"], "converted-jsonl")
        self.assertEqual((output / "raw_demo.jsonl").read_bytes(), b'{"raw":true}\r\n')


if __name__ == "__main__":
    unittest.main()
