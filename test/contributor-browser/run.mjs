import {execFileSync, spawnSync} from 'node:child_process';
import {createServer} from 'node:net';
import {randomBytes} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {resolve} from 'node:path';

const image = process.env.RIZZFORGE_TEST_IMAGE;
if (!image || !process.env.CONTRIBUTOR_PLAYWRIGHT || !process.env.CONTRIBUTOR_CHROMIUM) throw Error('Set RIZZFORGE_TEST_IMAGE, CONTRIBUTOR_PLAYWRIGHT and CONTRIBUTOR_CHROMIUM');
const root = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const integrator = resolve(root, '../main');
const name = `rizzforge-contrib-${randomBytes(6).toString('hex')}`;
const port = await new Promise((yes,no) => { const s=createServer(); s.once('error',no); s.listen(0,'127.0.0.1',()=>{const p=s.address().port; s.close(()=>yes(p));}); });
// There is a small bind race after releasing the probe socket; the helper fails
// closed if Docker cannot bind. Resources are intentionally retained.
const imageId = execFileSync('docker',['image','inspect','--format','{{.Id}}',image],{encoding:'utf8'}).trim();
console.log(`Synthetic isolated run: ${name}; image ${imageId}; loopback port ${port}`);
execFileSync('./infra/pi-test/run.sh',['start',name,String(port),imageId],{cwd:integrator,stdio:'inherit'});
const result=spawnSync(process.execPath,['--test','test/contributor-browser/browser.test.mjs'],{cwd:root,stdio:'inherit',env:{...process.env,CONTRIBUTOR_ORIGIN:`http://127.0.0.1:${port}`,CONTRIBUTOR_CONTAINER:name}});
if (result.error) throw result.error;
process.exitCode=result.status ?? 1;
