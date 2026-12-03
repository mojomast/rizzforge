import {mkdir, readFile, writeFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';

const manifest = async path => JSON.parse(await readFile(new URL(path, import.meta.url), 'utf8'));
if ((await manifest('./package.json')).dependencies.yjs !== (await manifest('../planner/package.json')).dependencies.yjs) {
  throw new Error('Browser and server must pin the same Yjs version');
}
const out = await build({
  footer: {js: `/*!\n${await readFile(new URL('../../infra/supply-chain/notice-browser-draft.txt', import.meta.url), 'utf8')}\n*/`},
  entryPoints: [fileURLToPath(new URL('../web/draft-src.js', import.meta.url))],
  bundle: true, minify: true, format: 'esm', target: 'es2022', legalComments: 'inline', write: false,
});
const bytes = out.outputFiles[0].contents;
if (bytes.length > 110 * 1024) throw new Error('Draft bundle exceeds 110 KiB');
await mkdir(new URL('./dist/', import.meta.url), {recursive: true});
await writeFile(new URL('./dist/draft.js', import.meta.url), bytes);
console.log(`Draft bundle: ${bytes.length} bytes`);
