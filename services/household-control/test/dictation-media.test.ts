import test from 'node:test';
import { ArtifactStore } from '../src/platform/artifacts.ts';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type {IncomingMessage,ServerResponse} from 'node:http';
import {createDictationRoute} from '../src/client-views/dictation.ts';
import type {RequestContext} from '../src/server.ts';

const context={profile:{id:'alex',role:'admin',capabilities:['chat','voiceInput']},device:{kind:'signed',deviceKind:'personal',deviceId:'synthetic-device'}} as RequestContext;
async function probe(mime:string,bytes:Buffer,actor=context){
 let status=0,body:any;
 const response={writeHead(code:number){status=code;},end(raw:string){body=JSON.parse(raw);}} as unknown as ServerResponse;
 const root=await mkdtemp(join(tmpdir(),'dictation-original-'));
 const artifacts=new ArtifactStore({root});await artifacts.initialize();
 const service=createDictationRoute({artifacts,script:'/synthetic/transcribe.py',assertCurrent(){}});
 try{await service.route({method:'POST',headers:{'content-type':mime}} as IncomingMessage,response,new URL('http://fixture.invalid/v1/dictation'),bytes,actor);const stored=await artifacts.list({profileId:actor.profile.id,canReadHousehold:false},{});
   if(status===503){assert.equal(stored.items.length,1);assert.deepEqual((await artifacts.read(stored.items[0].id,{profileId:actor.profile.id,canReadHousehold:false})).bytes,bytes);}
   else assert.equal(stored.items.length,0);
   return{status,body};}finally{service.close();await rm(root,{recursive:true,force:true});}
}
test('browser WebM and existing phone MP4 pass the same signed personal-device media adapter',async()=>{
 const webm=Buffer.concat([Buffer.from([0x1a,0x45,0xdf,0xa3]),Buffer.alloc(12)]),mp4=Buffer.from('0000ftyp00000000');
 for(const [mime,bytes] of [['audio/webm',webm],['audio/mp4',mp4]] as const){const result=await probe(mime,bytes);assert.equal(result.status,503);assert.equal(result.body.error,'dictation_unavailable','Valid media proceeds to the intentionally absent synthetic transcriber.');}
});
test('dictation retries return the same untouched original and linked transcript from the signed download path',async t=>{
 const root=await mkdtemp(join(tmpdir(),'family-dictation-'));
 const artifacts=new ArtifactStore({root:join(root,'store')});await artifacts.initialize();
 const script=join(root,'transcribe.py');await writeFile(script,'import json,sys\nassert sys.stdin.buffer.read().startswith(b"0000ftyp")\nprint(json.dumps({"text":"A fixture draft"}))');
 const route=createDictationRoute({artifacts,python:'/usr/bin/python3',model:root,script,assertCurrent(){}});
 const server=createServer(async(req,res)=>{
   const parts=[];for await(const bytes of req)parts.push(bytes);
   await route.route(req,res,new URL(req.url!,'http://localhost'),Buffer.concat(parts),context);
 });
 await new Promise<void>(done=>server.listen(0,'127.0.0.1',done));
 t.after(async()=>{await new Promise<void>(done=>server.close(()=>done()));route.close();await rm(root,{recursive:true,force:true});});
 const url='http://127.0.0.1:'+(server.address() as {port:number}).port+'/v1/dictation';
 const bytes=Buffer.from('0000ftyp00000000');
 const post=async()=>{const r=await fetch(url,{method:'POST',body:bytes,headers:{'content-type':'audio/mp4'}});assert.equal(r.status,200);return r.json();};
 const first=await post();assert.deepEqual(await post(),first);
 assert.equal(first.text,'A fixture draft');
 const meta=await artifacts.get(first.transcriptArtifactId,{profileId:'alex',canReadHousehold:false});
 assert.equal(meta.parentArtifactId,first.originalArtifactId);
 const get=await fetch(url+'/'+first.originalArtifactId+'/content');assert.equal(get.status,200);
 assert.deepEqual(Buffer.from(await get.arrayBuffer()),bytes);
 assert.equal((await artifacts.list({profileId:'alex',canReadHousehold:false},{})).items.length,2);
});
test('media types and container signatures cannot be mismatched',async()=>{
 for(const [mime,bytes]of [['audio/mp4',Buffer.from([0x1a,0x45,0xdf,0xa3,...Array(12).fill(0)])],['audio/webm',Buffer.from('0000ftyp00000000')],['text/plain',Buffer.from('0000ftyp00000000')]]as const){assert.equal((await probe(mime,bytes)).status,400);}
});
test('new browser media still requires the existing signed personal-device authority',async()=>{
 const result=await probe('audio/webm',Buffer.from([0x1a,0x45,0xdf,0xa3,...Array(12).fill(0)]),{...context,device:{...context.device,deviceKind:'display'}} as RequestContext);assert.equal(result.status,403);assert.equal(result.body.error,'dictation_device_required');
});
