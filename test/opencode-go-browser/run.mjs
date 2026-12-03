import {execFileSync, spawnSync} from 'node:child_process';
import {createServer} from 'node:net';
import {randomBytes} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {resolve} from 'node:path';

const image = process.env.RIZZFORGE_TEST_IMAGE;
if (!image || !process.env.CONTRIBUTOR_PLAYWRIGHT || !process.env.CONTRIBUTOR_CHROMIUM) throw Error('Set RIZZFORGE_TEST_IMAGE, CONTRIBUTOR_PLAYWRIGHT and CONTRIBUTOR_CHROMIUM');
const root = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const invite=process.argv[2]==='--invite';
if(process.argv.length!==(invite?3:2))throw Error('Usage: node test/opencode-go-browser/run.mjs [--invite]');
const name = `rizzforge-${invite?'invite':'contrib'}-${randomBytes(6).toString('hex')}`;
const port = await new Promise((yes,no) => { const s=createServer(); s.once('error',no); s.listen(0,'127.0.0.1',()=>{const p=s.address().port; s.close(()=>yes(p));}); });
// There is a small bind race after releasing the probe socket; the helper fails
// closed if Docker cannot bind. Dispose only resources labeled with our nonce.
const imageId = execFileSync('docker',['image','inspect','--format','{{.Id}}',image],{encoding:'utf8'}).trim();
console.log(`Synthetic isolated run: ${name}; image ${imageId}; loopback port ${port}`);
try {
  execFileSync('./infra/pi-test/run.sh',['start',name,String(port),imageId],{cwd:root,stdio:'inherit'});
  const url=`http://127.0.0.1:${port}`;
  const result=spawnSync(process.execPath,['--test',invite?'test/contributor-invite-browser/invite.test.mjs':'test/opencode-go-browser/browser.test.mjs'],{cwd:root,stdio:'inherit',env:{...process.env,CONTRIBUTOR_ORIGIN:url,CONTRIBUTOR_CONTAINER:name,INVITE_TEST_ORIGIN:url,INVITE_TEST_CONTAINER:name,GO_BROWSER_ORIGIN:url,GO_BROWSER_CONTAINER:name}});
  if (result.error) throw result.error;
  process.exitCode=result.status ?? 1;
} finally {
  for(const [type,names] of [['container',[name,`${name}-worker`]],['volume',['data','socket','key'].map(v=>`${name}-${v}`)]]){
    for(const n of names){
      const label=`{{index ${type==='container'?'.Config.Labels':'.Labels'} "org.rizzforge.pi.installation"}}`;
      const r=spawnSync('docker',[type,'inspect','--format',label,n],{encoding:'utf8'});
      if(r.status===0&&r.stdout.trim()===name)execFileSync('docker',[type,'rm',...(type==='container'?['-fv']:[]),n],{stdio:'ignore'});
    }
  }
}
