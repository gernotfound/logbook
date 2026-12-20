import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = file => readFile(path.join(root, file), 'utf8');
const [tokens, splash] = await Promise.all([
  read('src/styles/tokens.css'),
  read('src/styles/appearance-splash.css'),
]);
const output = '/* Generated from src/styles/tokens.css and appearance-splash.css. */\n' + tokens.trimEnd() + '\n\n' + splash;
const target = path.join(root, 'public/appearance.css');
if (process.argv.includes('--check')) {
  if (await readFile(target, 'utf8') !== output) {
    console.error('public/appearance.css is out of date; run node scripts/generate-appearance.mjs');
    process.exitCode = 1;
  }
} else {
  await writeFile(target, output);
}
