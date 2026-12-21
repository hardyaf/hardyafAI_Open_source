import {createHash} from 'node:crypto';
import {writeFile} from 'node:fs/promises';
import path from 'node:path';
import type {ArtifactStore,ArtifactScope,ArtifactPrincipal} from '../platform/artifacts.ts';
import type {WorkshopConfiguration} from '../platform/workshop-profile.ts';
import {exportWorkshopFile} from './workshop-deliveries.ts';
import {outputMediaType} from '../platform/artifacts.ts';
import {DomainError,domainErrorCode} from './common.ts';
function filename(value:unknown){
  const chars=Array.from(path.posix.basename(String(value??'attachment.bin').replace(/\\/g,'/')).replace(/[\x00-\x1f\x7f]/g,'_'));
  while(Buffer.byteLength(chars.join(''))>200)chars.pop();const name=chars.join('');return !name||name==='.'||name==='..'?'attachment.bin':name;
}
/** Materialized provider results remain owned by the existing artifact service. */
export async function deliverEmailResult(options:{value:unknown;input:Record<string,unknown>;artifacts:ArtifactStore;
  scope:ArtifactScope;principal:ArtifactPrincipal;workshop?:WorkshopConfiguration;assertCurrent():void}){
  const value=options.value as any,receipt=value?.result,message=receipt?.result;
  if(value?.source!=='connected_google'||receipt?.operation!=='gmail.get'||!message||typeof message!=='object')return options.value;
  const attachment=message.kind==='attachment';
  if(!attachment&&(!['file','both'].includes(String(options.input.delivery))||typeof message.body!=='string'))return options.value;
  options.assertCurrent();
  let bytes:Buffer;
  if(attachment){
    if(typeof message.data!=='string'||!/^[A-Za-z0-9_-]*$/.test(message.data))throw new DomainError('email_attachment_invalid');
    bytes=Buffer.from(message.data,'base64url');
    if(bytes.toString('base64url')!==message.data||createHash('sha256').update(bytes).digest('hex')!==message.sha256)throw new DomainError('email_attachment_invalid');
  }else bytes=Buffer.from(message.body,'utf8');
  const digest=createHash('sha256').update(bytes).digest('hex'),name=attachment?filename(message.filename):filename(message.id+'.txt');
  const mimeType=attachment?outputMediaType(message.mimeType):'text/plain';
  let workspaceError:string|undefined;
  let workspacePath:string|undefined,workspaceDelivery:'available'|'unavailable'|'not_requested'=options.workshop?'unavailable':'not_requested';
  const metadata=await options.artifacts.importOutput(options.scope,options.principal,{filename:name,mimeType,
    idempotencyKey:'email:'+createHash('sha256').update(JSON.stringify([receipt.connectionId,message.messageId??message.id,message.attachmentId??message.partId??null,name,digest])).digest('hex')},async destination=>{
    await writeFile(destination,bytes);options.assertCurrent();
  },options.assertCurrent);
    if(options.workshop){
      try{
        const copy=await exportWorkshopFile({configuration:options.workshop,artifacts:options.artifacts,principal:options.principal,
          artifactId:metadata.id,destination:'/workspace/attachments/'+digest+'/'+name,assertCurrent:options.assertCurrent});
        workspacePath=copy.workspacePath;workspaceDelivery='available';
      }catch(error){options.assertCurrent();workspaceError=domainErrorCode(error);}
    }
  const file={artifactId:metadata.id,filename:metadata.filename,mimeType:metadata.mimeType,byteLength:metadata.byteLength,sha256:metadata.sha256,workspaceDelivery,...(workspaceError?{workspaceError}:{}),...(workspacePath?{workspacePath}:{})};
  if(attachment){const {data,...description}=message;return {...value,result:{...receipt,result:{...description,file}}};}
  if(options.input.delivery==='both')return {...value,result:{...receipt,result:{...message,bodyFile:{...file,...message.bodyWindow}}}};
  const window=message.bodyWindow;
  return {...value,result:{...receipt,result:{...message,body:'',bodyComplete:false,bodyTruncated:true,
    bodyFile:{...file,...window},bodyWindow:window?{...window,endOffset:window.offset,nextOffset:window.offset,complete:false}:window,
    omissions:[...new Set([...(message.omissions??[]),'body_delivered_as_file'])]}}};
}
