import test from 'node:test';
import {readFile} from 'node:fs/promises';
import {fixtureClients,check} from '../e2e/device-helper.mjs';

test('production HTTP retention, history binding, and authorization ordering', {timeout: 240000}, async () => {
  const clients=fixtureClients(process.env.RIZZFORGE_ORIGIN), anon=clients.anonymous;
  const secret=clients.remember((await readFile(`${process.env.RIZZFORGE_DATA}/setup-token`,'utf8')).trim());
  const setup=await anon.send('setup','/internal/setup',{setupSecret:secret,displayName:'Synthetic owner',projectName:'Synthetic retention'});
  check(setup.status===201,'setup failed');
  const owner=clients.human(setup);
  const [project]=(await owner.expect('projects',200,'/api/v1/projects')).items;
  const api=`/api/v1/projects/${project.id}`, internal=`/internal/projects/${project.id}`;
  const first=await owner.request('initial snapshot',api+'/event-snapshot');
  const history=first.headers.get('rizzforge-event-history'), snapshot=await first.json();
  check(first.status===200 && history && snapshot.sequence==='0','empty snapshot/history');
  let revision=(await owner.expect('initial view',200,internal+'/view')).revision;
  for(let i=0;i<1001;i++){
    await owner.expect('synthetic note',201,internal+'/notes',{expectedRevision:revision++,title:'Synthetic note',text:'Retention fixture.'});
  }
  const event=api+'/events', hdr={'rizzforge-event-history':history,'last-event-id':'0'};
  const old=await owner.request('expired cursor',event,undefined,{headers:hdr});
  check(old.status===410 && (await old.json()).code==='resync_required','old bound cursor must expire');
  const newStream=await owner.request('new unbound stream',event);
  check(newStream.status===410 && (await newStream.json()).code==='resync_required','new stream without cursor starts outside retention');
  const deny=await anon.request('anonymous old cursor',event,undefined,{headers:hdr});
  check(deny.status===401 && !deny.headers.has('rizzforge-event-history') && (await deny.json()).code==='authentication_required','auth before retention');
  const boundary=await owner.request('boundary cursor',event,undefined,{headers:{...hdr,'last-event-id':'1'}});
  check(boundary.status===200 && boundary.headers.get('rizzforge-event-history')===history,'retention boundary must stream');
  const reader=boundary.body.getReader(); const chunk=await reader.read();
  check(new TextDecoder().decode(chunk.value).includes('id: 2\n'),'boundary first retained event');
  await reader.cancel();
  const fresh=await owner.request('fresh snapshot',api+'/event-snapshot'); const body=await fresh.json();
  check(fresh.status===200 && fresh.headers.get('rizzforge-event-history')===history && body.sequence==='1001','fresh snapshot watermark');
  const resumed=await owner.request('resume snapshot watermark',event,undefined,{headers:{...hdr,'last-event-id':body.sequence}});
  check(resumed.status===200 && resumed.headers.get('rizzforge-event-history')===history,'resume with bound snapshot');
  const resumedReader=resumed.body.getReader();
  check(new TextDecoder().decode((await resumedReader.read()).value).startsWith(': heartbeat'),'resume heartbeat');
  await resumedReader.cancel();
  const bad={'rizzforge-event-history':'00000000-0000-4000-8000-000000000000'};
  for(const route of [event,api+'/event-snapshot']){
    const mismatch=await owner.request('history mismatch',route,undefined,{headers:bad});
    check(mismatch.status===410 && (await mismatch.json()).code==='resync_required','authorized mismatch');
    const noauth=await anon.request('anonymous mismatch',route,undefined,{headers:bad});
    check(noauth.status===401 && !noauth.headers.has('rizzforge-event-history') && (await noauth.json()).code==='authentication_required','auth first on mismatch');
    const foreign=await owner.request('foreign project mismatch',route.replace(api,'/api/v1/projects/synthetic-other'),undefined,{headers:bad});
    check(foreign.status===404 && !foreign.headers.has('rizzforge-event-history'),'project scope first');
  }
  const malformed=await anon.request('anonymous malformed cursor',event,undefined,{headers:{'last-event-id':'x'}});
  const malformedBody=await malformed.json();
  check(malformed.status===400 && malformedBody.code==='invalid_parameter','cursor syntax checked before auth');
});
