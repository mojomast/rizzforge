import {readFile} from 'node:fs/promises';
import {extname} from 'node:path';
import {fail} from '../store.mjs';

const directory=new URL('../../web/studio-ui/',import.meta.url);
const types={'.js':'text/javascript','.css':'text/css','.woff':'font/woff','.woff2':'font/woff2','.ttf':'font/ttf','.wasm':'application/wasm','.png':'image/png','.svg':'image/svg+xml','.txt':'text/plain'};
let files;
export async function studioAsset(req,res,path){
  if(!path.startsWith('/studio-ui/'))return false;
  if(req.method!=='GET')fail(405,'method_not_allowed');
  const name=path.slice('/studio-ui/'.length);
  if(!files){try{files=new Set(JSON.parse(await readFile(new URL('files.json',directory),'utf8')));}catch{fail(503,'studio_bundle_unavailable');}}
  if(!files.has(name))fail(404,'not_found');
  const bytes=await readFile(new URL(name,directory));
  res.writeHead(200,{'Content-Type':types[extname(name).toLowerCase()]??'application/octet-stream'});res.end(bytes);return true;
}
