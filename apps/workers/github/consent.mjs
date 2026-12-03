import {createPublicKey,verify} from 'node:crypto';
import {canonical} from '../../../packages/contracts/index.mjs';

// UTF-8, domain-separated from enrollment, login and device challenges. The
// approver signs the complete intent, not a server-supplied permission bit.
export function consentBytes({workspaceId,projectId,stamp,approverId,deviceId,cardId,reviewerDevice,reviewerProvider,worker,writer,target}){
  return Buffer.from(canonical(['rizzforge/human-merge-consent/v1',workspaceId,projectId,stamp,approverId,deviceId,
    cardId,reviewerDevice,reviewerProvider,worker,writer,target]));
}
export function verifiedConsent(encoded,signature,fields){
  if(typeof encoded!=='string'||!/^[A-Za-z0-9_-]{59}$/.test(encoded)||typeof signature!=='string'||!/^[A-Za-z0-9_-]{86}$/.test(signature))return false;
  try{
    const key=createPublicKey({key:Buffer.from(encoded,'base64url'),format:'der',type:'spki'});
    const sig=Buffer.from(signature,'base64url');
    return key.asymmetricKeyType==='ed25519'&&key.export({format:'der',type:'spki'}).toString('base64url')===encoded&&
      sig.toString('base64url')===signature&&verify(null,consentBytes(fields),key,sig);
  }catch{return false;}
}
