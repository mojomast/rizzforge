import {createHash} from 'node:crypto';
import {mkdir, readFile, writeFile} from 'node:fs/promises';
import {join, resolve} from 'node:path';

// Narrow production-only adaptation. Never mutate node_modules, allow data:
// images, or fall back to the network. A changed distribution must be audited.
const vendorChunk = /[/\\]@excalidraw[/\\]excalidraw[/\\]dist[/\\]prod[/\\]chunk-K2UTITRG\.js$/;
const digest = '72b54e8e9b3c17c69f1dd5e40203bfaed62313bc611b86ecb8a1625a12562e51';
const icons = ['image', 'image-unavailable', 'external-link', 'shape-link'];
const relativeResolver = 'if(t.startsWith("data"))return[t];if(t.startsWith(Wn))return[];if(t.startsWith("http"))return[new URL(t)];let n=t.replace(/^\\/+/,""),r=[];if(typeof window.EXCALIDRAW_ASSET_PATH=="string"){let o=this.normalizeBaseUrl(window.EXCALIDRAW_ASSET_PATH);r.push(new URL(n,o))}else Array.isArray(window.EXCALIDRAW_ASSET_PATH)&&window.EXCALIDRAW_ASSET_PATH.forEach(o=>{let i=this.normalizeBaseUrl(o);r.push(new URL(n,i))});return r.push(new URL(n,jn.ASSETS_FALLBACK_URL)),r}';
const fallbackDeclaration = 'P(jn,"ASSETS_FALLBACK_URL",`https://esm.sh/${M.PKG_NAME?`${M.PKG_NAME}@${M.PKG_VERSION}`:"@excalidraw/excalidraw"}/dist/prod/`);';

export function adaptExcalidraw(source) {
  if (createHash('sha256').update(source).digest('hex') !== digest) {
    throw new Error('Excalidraw 0.18.1 offline adapter: unreviewed vendor source');
  }
  const assets = [];
  const replaceOnce = (text, replacement) => {
    if (source.split(text).length !== 2) throw new Error('Unexpected Excalidraw asset source');
    source = source.replace(text, () => replacement);
  };
  replaceOnce(relativeResolver, 'return /^\\.\\/fonts\\/[\\w-]+\\/[\\w-]+\\.woff2$/.test(t)?[new URL(t,window.location.origin+"/studio-ui/")]:[]}');
  replaceOnce(fallbackDeclaration, '');
  // The signed-off chunk creates four image nodes at module evaluation. Use
  // the original build-time literals, never SVG from a projection or user.
  source = source.replace(/\b(J1|Y1|rs|os)\.src=`data:\$\{H\.svg\}, ?\$\{encodeURIComponent\('(<svg .*?<\/svg>)'\)\}`/g,
    (_match, variable, svg) => {
      const name = icons[assets.length];
      if (!name) throw new Error('Unexpected Excalidraw icon');
      const literal = svg.includes(' xmlns=') ? svg : svg.replace('<svg ', '<svg xmlns="http://www.w3.org/2000/svg" ');
      assets.push({name: `${name}.svg`, svg: literal});
      return `${variable}.src="/studio-ui/excalidraw-icons/${name}.svg"`;
    });
  if (assets.length !== icons.length) throw new Error('Missing Excalidraw local icons');
  return {source, assets};
}

export function excalidrawOfflinePlugin() {
  let assets;
  return {name: 'excalidraw-offline', setup(build) {
    const {outdir, absWorkingDir = process.cwd()} = build.initialOptions;
    if (!outdir) throw new Error('Excalidraw offline adapter requires a build outdir');
    build.onStart(() => { assets = undefined; });
    // The view renders authorized scene data; it does not import or save local
    // files. The upstream picker preloads three async chunks just by being
    // imported, producing unhandled rejections if a viewer disconnects.
    build.onLoad({filter: /[/\\]browser-fs-access[/\\]dist[/\\]index\.mjs$/}, async ({path}) => {
      const bytes=await readFile(path);
      if(createHash('sha256').update(bytes).digest('hex') !== 'ba0e66694e0338254e130e51b9609546d127a843efea02807b36b035e5349d28')throw Error('Recheck pinned browser file picker');
      return {contents:`export const supported=false; const unavailable=async()=>{throw new Error('File picker is unavailable in Sketch')}; export {unavailable as fileOpen,unavailable as fileSave,unavailable as directoryOpen};`,loader:'js'};
    });
    build.onLoad({filter: /chunk-K2UTITRG\.js$/}, async ({path}) => {
      if (!vendorChunk.test(path)) return;
      const result = adaptExcalidraw(await readFile(path, 'utf8'));
      assets = result.assets;
      return {contents: result.source, loader: 'js'};
    });
    build.onEnd(async result => {
      if (result.errors.length) return;
      if (!assets) return {errors: [{text: 'Pinned Excalidraw renderer was not adapted; check the package version and production build conditions.'}]};
      const directory = resolve(absWorkingDir, outdir, 'excalidraw-icons');
      await mkdir(directory, {recursive: true});
      await Promise.all(assets.map(({name, svg}) => writeFile(join(directory, name), svg)));
    });
  }};
}
