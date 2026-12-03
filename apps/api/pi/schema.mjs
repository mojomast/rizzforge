// T0 closed wire schemas. No user-controlled schema, URI, SDK descriptor or endpoint.
import Ajv from 'ajv';
import {piSettingsWire} from './settings-wire.mjs';
const text={type:'string'},id={type:'string',pattern:'^[A-Za-z0-9][A-Za-z0-9_-]{0,95}$'}, rev={type:'integer',minimum:1},uint={type:'integer',minimum:0};
const obj=(properties,required=Object.keys(properties))=>({type:'object',properties,required,additionalProperties:false});
const arr=(items,extra={})=>({type:'array',items,...extra});
const choice=(...values)=>({enum:values}),maybe=s=>({anyOf:[s,{type:'null'}]});
const source=obj({id,revision:rev}),sources=arr(source,{minItems:2,maxItems:16,uniqueItems:true});
const job=obj({id,revision:rev,state:choice('queued','running','proposed','failed','canceled'),reason:maybe(text),configRevision:rev,profileId:id,profileRevision:rev,credentialVersion:uint,providerId:id,modelId:id,mode:choice('test'),selected:sources,proposalId:maybe(id),accounting:choice('reserved_test','settled_test','released_test','uncertain_test')});
const ajv=new Ajv({strict:true});
const jobsWire=Object.fromEntries(Object.entries({
  piCreateJob:[obj({expectedRevision:rev,selected:sources,prompt:{type:'string',minLength:1,maxLength:2048}}),job],
  piListJobs:[null,obj({items:arr(job,{maxItems:20})})],piGetJob:[null,job],piCancelJob:[obj({expectedRevision:rev}),job],
}).map(([name,[i,o]])=>[name,{validateBody:i&&ajv.compile(i),output:ajv.compile(o)}]));
export const piWire={...piSettingsWire,...jobsWire};
