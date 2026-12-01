import { execFileSync } from 'node:child_process';
import { lstat, readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import MarkdownIt from 'markdown-it';

const markdown = new MarkdownIt({ html: true });
let parser;

async function loadMermaid() {
  if (typeof window === 'undefined') {
    const { JSDOM } = await import('jsdom');
    globalThis.window = new JSDOM('').window;
  }
  return (await import('mermaid')).default;
}

export async function checkMarkdown(source) {
  const failures = [];
  for (const fence of markdown.parse(source, {})) {
    if (fence.type !== 'fence' || fence.info.trim().split(/\s+/, 1)[0] !== 'mermaid') continue;
    parser ??= loadMermaid();
    const mermaid = await parser;
    try {
      await mermaid.parse(fence.content);
    } catch (error) {
      failures.push({ line: fence.map[0] + 1, message: error.message });
    }
  }
  return failures;
}

async function main(args) {
  const requested = args.filter((arg) => arg !== '--');
  const files = requested.length ? requested : execFileSync('git', [
    'ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', ':(icase)*.md',
  ], { encoding: 'utf8' }).split('\0').filter(Boolean);

  let failed = false;
  let checkedFiles = 0;
  for (const file of new Set(files)) {
    const metadata = await lstat(file, { throwIfNoEntry: false });
    if (!metadata && !requested.length) continue;
    if (!metadata?.isFile() || !/\.md$/i.test(file)) {
      if (!requested.length) continue;
      throw new Error(`Expected a Markdown file: ${file}`);
    }
    const failures = await checkMarkdown(await readFile(file, 'utf8'));
    checkedFiles++;
    for (const { line, message } of failures) {
      console.error(`${file}:${line}: ${message.trim()}`);
      failed = true;
    }
  }
  if (failed) process.exitCode = 1;
  else console.log(`Mermaid syntax check passed (${checkedFiles} Markdown files).`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
