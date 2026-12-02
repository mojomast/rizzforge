import {readFile,access} from 'node:fs/promises';
import {resolve,dirname,relative,isAbsolute,sep} from 'node:path';
import assert from 'node:assert/strict';
const root=process.cwd();let checked=0;
for(const file of ['README.md','docs/status.md','docs/development.md']){
  const text=await readFile(file,'utf8');
  for(const m of text.matchAll(/!?\[[^\]]*\]\(([^ )]+)\)/g)){
    if(/^(https?:|#)/.test(m[1]))continue;
    const path=resolve(root,dirname(file),m[1].split('#')[0]);
    const fromRoot=relative(root,path);
    assert.ok(fromRoot && fromRoot!=='..' && !fromRoot.startsWith('..'+sep) && !isAbsolute(fromRoot));
    await access(path);
    if(m[0].startsWith('!')){assert.match(m[0],/^!\[.{12,}\]/);const b=await readFile(path);assert.equal(b.toString('ascii',1,4),'PNG');assert.ok(b.readUInt32BE(16)>=700);}
    checked++;
  }
}
console.log(`Public documentation: ${checked} local references resolve.`);
