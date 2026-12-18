// Offline. node replay.mjs /path/to/rizzforge [trusted-git-revision]
// Failure (exit 1) means the implementation does not meet the expected behavior.
import {execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
const load=name=>JSON.parse(readFileSync(new URL(name,import.meta.url)));
const cases=load('inputs.json');
const rev=process.argv[3]||cases.runtime;
const src=name=>execFileSync('git',['-C',process.argv[2],'show',`${rev}:apps/api/operations/${name}.mjs`],{encoding:'utf8'});
const js=text=>import('data:text/javascript;base64,'+Buffer.from(text).toString('base64'));
const {summarizeObservedPackages:reduce}=await js(src('operational-state').replace(/^import .*?;$/gm,''));
const {extractVerificationRunDetails:parse}=await js(src('actionable-subjects')+'\nexport {extractVerificationRunDetails};');
const tests=[];
for (const c of cases.archives){
  for(const a of c.files||[]){const bytes=readFileSync(new URL(a.path,import.meta.url));if(createHash('sha256').update(bytes).digest('hex')!==a.sha256)throw Error('wrong ZIP bytes');}
  const rows=reduce({actionable_subject:c.evidence});
  const actual=rows.map(x=>({sha256:x.sha256,execution:x.executionResult,compliant:x.packageFullyCompliant,winningEvidence:x.currentVerificationRun?.commentId,failedScopes:x.failedScopes}));
  const passed=actual.length===c.expected.length && c.expected.every(e=>actual.some(a=>a.sha256===e.sha256&&a.execution===e.execution&&a.compliant===e.compliant));
  tests.push({case:c.name,passed,actual});
}
for(const c of cases.wording){const got=parse(c.text)?.failedChecks||[];tests.push({case:c.name,actual:got,passed:JSON.stringify(got)===JSON.stringify(c.expected)});}
console.log(JSON.stringify({rev,tests},null,2));if(tests.some(t=>!t.passed))process.exitCode=1;
