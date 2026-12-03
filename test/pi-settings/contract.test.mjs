import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {piWire} from '../../apps/api/pi/schema.mjs';
import {modelStatement} from '../../apps/planner/test-worker/protocol.mjs';

const fixture=file=>JSON.parse(readFileSync(new URL(`../../contracts/examples/${file}.json`,import.meta.url)));

test('every advertised sandbox pair exists as an exact pinned Pi descriptor; no model discovery',async()=>{
  const settings=fixture('pi-settings');assert(piWire.piGetSettings.output(settings));
  const {fauxProvider}=await import('../../apps/planner/node_modules/@earendil-works/pi-ai/dist/index.js');
  for(const row of settings.catalog){
    const handle=fauxProvider({api:'faux',provider:row.providerId,models:row.modelIds.map(id=>({id}))});
    for(const id of row.modelIds){
      const m=handle.getModel(id);assert.deepEqual([m.provider,m.id,m.api],[row.providerId,id,'faux']);assert(modelStatement(m.provider,m.id));
    }
    assert.equal(handle.state.callCount,0);
  }
  assert(piWire.piGetJob.output(fixture('pi-job')));
  assert.equal(piWire.piGetJob.output({...fixture('pi-job'),credential:'should-never-be-serializable'}),false);
  assert.equal(piWire.piCreateJob.validateBody({expectedRevision:3,selected:fixture('pi-job').selected,prompt:'test',modelId:'not-server-selected'}),false);
});
