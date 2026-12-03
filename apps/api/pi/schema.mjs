// T0 closed wire schemas. No user-controlled schema, URI, SDK descriptor or endpoint.
import Ajv from 'ajv';
const text={type:'string'},id={type:'string',pattern:'^[A-Za-z0-9][A-Za-z0-9_-]{0,95}$'}, rev={type:'integer',minimum:1},uint={type:'integer',minimum:0};
const obj=(properties,required=Object.keys(properties))=>({type:'object',properties,required,additionalProperties:false});
const arr=(items,extra={})=>({type:'array',items,...extra});
const choice=(...values)=>({enum:values}),maybe=s=>({anyOf:[s,{type:'null'}]});
const source=obj({id,revision:rev}),sources=arr(source,{minItems:2,maxItems:16,uniqueItems:true});
const mutation={oneOf:[obj({action:choice('unchanged','unlink')}),obj({action:choice('replace'),value:{type:'string',minLength:1,maxLength:4096}})]};
const profile=obj({id,revision:rev,providerId:id,modelId:id,credentialState:choice('none','stored','missing'),credentialVersion:uint,checkState:choice('unchecked','test_ok','missing')});
const settings=obj({revision:rev,mode:choice('demo','test','disabled'),activeProfileId:maybe(id),catalog:arr(obj({providerId:id,label:text,modelIds:arr(id),endpoint:choice('local-deterministic'),checkSupported:{type:'boolean'}})),profiles:arr(profile),liveEnabled:{const:false}});
const job=obj({id,revision:rev,state:choice('queued','running','proposed','failed','canceled'),reason:maybe(text),configRevision:rev,profileId:id,profileRevision:rev,credentialVersion:uint,providerId:id,modelId:id,mode:choice('test'),selected:sources,proposalId:maybe(id),accounting:choice('reserved_test','settled_test','released_test','uncertain_test')});
const ajv=new Ajv({strict:true});
export const piWire=Object.fromEntries(Object.entries({
  piGetSettings:[null,settings],
  piSaveProfile:[obj({expectedRevision:rev,profileId:id,providerId:id,modelId:id,credential:mutation},['expectedRevision','providerId','modelId','credential']),settings],
  piCheckProfile:[obj({expectedRevision:rev,profileRevision:rev}),settings],
  piSelect:[{oneOf:[obj({expectedRevision:rev,mode:choice('demo','disabled')}),obj({expectedRevision:rev,mode:choice('test'),profileId:id,profileRevision:rev})]},settings],
  piCreateJob:[obj({expectedRevision:rev,selected:sources,prompt:{type:'string',minLength:1,maxLength:2048}}),job],
  piListJobs:[null,obj({items:arr(job,{maxItems:20})})],piGetJob:[null,job],piCancelJob:[obj({expectedRevision:rev}),job],
}).map(([name,[i,o]])=>[name,{validateBody:i&&ajv.compile(i),output:ajv.compile(o)}]));
