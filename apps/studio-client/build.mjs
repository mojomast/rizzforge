import {build} from 'esbuild';
import {readdir,readFile,writeFile,cp,mkdir} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {gzipSync} from 'node:zlib';
import {excalidrawOfflinePlugin} from './excalidraw-build.mjs';
import {collectNotices} from './collect-notices.mjs';

process.chdir(path.dirname(fileURLToPath(import.meta.url)));
const out='dist';
const bundle=await build({entryPoints:['chat.jsx','map.jsx','sketch.jsx','parity.jsx','semantic-tools.jsx'],outdir:out,bundle:true,
  splitting:true,format:'esm',target:'es2022',metafile:true,minify:true,conditions:['production','browser'],
  jsx:'automatic',plugins:[excalidrawOfflinePlugin()],define:{'process.env.NODE_ENV':'"production"','process.env.IS_PREACT':'false'},
  chunkNames:'chunks/[name]-[hash]',assetNames:'assets/[name]-[hash]',legalComments:'eof',
  loader:{'.woff2':'file','.woff':'file','.ttf':'file','.png':'file','.svg':'file','.wasm':'file'}});
// The font loader builds its font paths at runtime. Serve the pinned source
// tree locally, including the font-specific notices, under its expected names.
const fonts='node_modules/@excalidraw/excalidraw/dist/prod/fonts';
await cp(fonts,`${out}/fonts`,{recursive:true});
await collectNotices({metafile:bundle.metafile,outdir:out});
const assets=[];
async function walk(dir){for(const e of await readdir(dir,{withFileTypes:true})){const p=path.join(dir,e.name);if(e.isDirectory())await walk(p);else if(e.isFile()&&/\.(js|css|woff2?|svg|png|ttf|wasm|txt)$/i.test(e.name))assets.push(path.relative(out,p));}}
await walk(out);
await mkdir(out,{recursive:true});await writeFile(`${out}/files.json`,JSON.stringify(assets.sort()));
for(const p of Object.keys(bundle.metafile.outputs).filter(p=>/^dist\/\w+\.js$/.test(p))){const bytes=await readFile(p);console.log(`${p}: entry ${bytes.length} bytes, gzip ${gzipSync(bytes).length} (shared chunks additional)`);}
