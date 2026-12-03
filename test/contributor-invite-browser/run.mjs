import {execFileSync,spawnSync} from 'node:child_process';
import {createServer} from 'node:net';
import {randomBytes} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {resolve} from 'node:path';
const image=process.env.RIZZFORGE_TEST_IMAGE;
if(!image||!process.env.CONTRIBUTOR_PLAYWRIGHT||!process.env.CONTRIBUTOR_CHROMIUM||!process.env.TMPDIR) throw Error('Set RIZZFORGE_TEST_IMAGE, CONTRIBUTOR_PLAYWRIGHT, CONTRIBUTOR_CHROMIUM and TMPDIR');
const root=resolve(fileURLToPath(new URL('../..',import.meta.url)));
const name=`rizzforge-invite-${randomBytes(6).toString('hex')}`;
const port=await new Promise((ok,fail)=>{const s=createServer();s.once('error',fail);s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>ok(p));});});
let id;
try { id=execFileSync('docker',['image','inspect','--format','{{.Id}}',image],{encoding:'utf8',stdio:['ignore','pipe','ignore']}).trim();
  execFileSync('./infra/pi-test/run.sh',['start',name,String(port),id],{cwd:resolve(root,'../main'),stdio:'ignore'});
} catch {throw Error('Fresh isolated installation failed to start');}
console.log(`Fresh synthetic installation ${name}; image ${id}`);
const child=spawnSync(process.execPath,['--test','test/contributor-invite-browser/invite.test.mjs'],{cwd:root,stdio:'inherit',env:{...process.env,INVITE_TEST_ORIGIN:`http://127.0.0.1:${port}`,INVITE_TEST_CONTAINER:name}});
if(child.error)throw Error('Test process did not start');
process.exitCode=child.status??1;
