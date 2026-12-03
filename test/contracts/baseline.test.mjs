import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { document, schemas, routes } from '../../packages/contracts/index.mjs';
const fixture = name => JSON.parse(readFileSync(new URL(`../../contracts/examples/${name}.json`, import.meta.url)));
test('tracked examples satisfy the shipped validators; foreign extra event content is forbidden',()=>{
  for (const [key,name] of [['CompilerInput','compiler-input'],['CompilerOutput','compiler-output'],['ProjectEvent','event'],['EventSnapshot','event-snapshot']]) assert.ok(schemas[key](fixture(name)));
  assert.equal(schemas.ProjectEvent({...fixture('event'),message:'not a signal'}),false);
});
test('bundled OpenAPI resolves every reference and has one guarded binding per operation',()=>{
  function walk(n){if(n===null||typeof n!=='object')return; if(n.$ref){assert.match(n.$ref,/^#\//);assert.ok(n.$ref.slice(2).split('/').reduce((v,k)=>v[k],document));} Object.values(n).forEach(walk);}
  walk(document);assert.equal(new Set(routes.map(r=>r.op)).size,routes.length);
  for(const r of routes){assert.ok(r.scope);if(r.method==='POST') assert.ok(r.parameters.some(p=>p.name==='Idempotency-Key'&&p.required));}
});
