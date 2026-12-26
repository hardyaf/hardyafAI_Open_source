import {strict as assert} from "node:assert";
import {test} from "node:test";
import {mkdtemp,rm} from "node:fs/promises";
import path from "node:path";
import {tmpdir} from "node:os";
import {ArtifactStore} from "../src/platform/artifacts.ts";
import {NativeChatImages,displayAssistantMedia,displayAssistantReply} from "../src/native-chat-images.ts";
import {ImageQueue} from "../src/image-shift/queue.mjs";
import {registerLocalImages} from "../../../plugins/household-domains/native-local-images.mjs";
import type {Conversation} from "../src/domain.ts";

const png=Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+k+l8AAAAASUVORK5CYII=","base64");
const uuid="70afb2d5-f1b1-4e01-8611-031309b86db3";
const nativeId="artifact_managed_image_"+uuid;
const chat:Conversation={id:"conv-one",ownerProfileId:"alex",agentId:"main",sessionKey:"hardy-home:one",title:"Pictures",presetId:null,audience:"private",updatedAt:new Date().toISOString()};

test("a delivered managed image is persisted once and replayed after the native download grant expires",async()=>{
  const dir=await mkdtemp(path.join(tmpdir(),"native-images-"));
  try {
    const store=new ArtifactStore({root:path.join(dir,"artifacts")});await store.initialize();
    let downloads=0,reads=0;
    const images=new NativeChatImages(store,"ws://127.0.0.1:18789",async p=>{
      downloads++;assert.equal(p.sessionKey,chat.sessionKey);assert.equal(p.artifactId,nativeId);
      return {artifact:{id:nativeId,type:"image",sessionKey:"agent:main:"+chat.sessionKey,mimeType:"image/png",sizeBytes:png.length},
        url:"/api/chat/media/outgoing/"+uuid+"?mediaTicket=opaque"};
    },async()=>{reads++;return new Response(png,{headers:{"content-type":"image/png"}});});
    const page={messages:[{role:"assistant",content:[{type:"image",artifactId:nativeId}]}]};
    const [a,b]:any[]=await Promise.all([images.project(chat,page),images.project(chat,page)]);
    const id=a.messages[0].content[1].text;
    assert.match(id,/^artifact-[a-f0-9]{64}$/);assert.deepEqual(a,b);
    assert.deepEqual(await images.project(chat,page),a);assert.equal(downloads,1);assert.equal(reads,1);
    const stored=await store.read(id,{profileId:"alex",canReadHousehold:true});
    assert.equal(stored.metadata.kind,"output");assert.equal(stored.metadata.conversationId,chat.id);
    assert.deepEqual(stored.bytes,png);
    await assert.rejects(()=>store.read(id,{profileId:"natasha",canReadHousehold:true}));
    for(const role of ["user","toolResult"]){const page={messages:[{role,content:[{type:"image",artifactId:nativeId}]}]};
      assert.deepEqual(await images.project(chat,page),page);}
    assert.equal(downloads,1);
  } finally {await rm(dir,{recursive:true,force:true});}
});

test("MEDIA display preserves code and replaces a trailing unavailable file with a note",()=>{
  assert.equal(displayAssistantMedia("Finished.\nMEDIA:/workspace/secret.png"),"Finished.\n\nAttachment unavailable in this chat.");
  const sample="~~~\nMEDIA:/example.png\n~~~";assert.equal(displayAssistantMedia(sample),sample);
  const id="artifact-"+"a".repeat(64);
  assert.equal(displayAssistantMedia("Done\nMEDIA:/tmp/test.png\n"+id),"Done\n\n"+id);
});

test("render control knobs round-trip through the queue and migrate a pre-knob database",async()=>{
  const dir=await mkdtemp(path.join(tmpdir(),"knobs-"));
  const old=process.env.HARDY_IMAGE_SHIFT_STATE;process.env.HARDY_IMAGE_SHIFT_STATE=dir;
  const {DatabaseSync}=await import("node:sqlite");
  try{
    const legacy=new DatabaseSync(path.join(dir,"requests.sqlite"));
    legacy.exec("CREATE TABLE image_requests (id TEXT PRIMARY KEY, chat TEXT NOT NULL, speaker TEXT NOT NULL, state TEXT NOT NULL, prompt TEXT, reference BLOB, output BLOB, cancel INTEGER NOT NULL DEFAULT 0, heartbeat INTEGER, created INTEGER NOT NULL, updated INTEGER NOT NULL, error TEXT)");
    legacy.close();
    const q=new ImageQueue(dir);
    const id=q.reserve({chat:"conv-one",speaker:"alex",source:"turn-one",invocation:"knobs-one",options:{quality:"high",size:"1024x1024"}});
    assert.deepEqual(JSON.parse(q.db.prepare("SELECT options FROM image_requests WHERE id=?").get(id).options),{quality:"high",size:"1024x1024"});
    q.queue(id,"A robot butler in a study",null,false);
    assert.equal(q.observe(id).state,"approved");
    const plain=q.reserve({chat:"conv-one",speaker:"alex",source:"turn-one",invocation:"knobs-two"});
    assert.equal(q.db.prepare("SELECT options FROM image_requests WHERE id=?").get(plain).options,null);
  } finally {
    if(old===undefined)delete process.env.HARDY_IMAGE_SHIFT_STATE;else process.env.HARDY_IMAGE_SHIFT_STATE=old;
    await rm(dir,{recursive:true,force:true});
  }
});
test("local provider starts ordinary jobs automatically, binds a drawing to its speaker, and preserves review mode",async()=>{
  const dir=await mkdtemp(path.join(tmpdir(),"local-render-"));
  const old=process.env.HARDY_IMAGE_SHIFT_STATE;process.env.HARDY_IMAGE_SHIFT_STATE=dir;
  const q=new ImageQueue(dir);
  try{
    let hook:any,provider:any;
    const api={registerTool(){},on:(_:unknown,listener:unknown)=>{hook=listener;},registerImageGenerationProvider:(p:unknown)=>{provider=p;}};
    registerLocalImages(api,async()=>({runtime:{localImageOwner:async(_:unknown,ref:unknown)=>{
      assert.equal(ref,"current-upload");return {chat:"conv-one",speaker:"theo",source:"turn-one",reference:png};
    }}}));
    const event={toolName:"image_generate",toolCallId:"one",params:{prompt:"Paint my drawing",image:"current-upload",deliveryMode:"review"}};
    const {params}=await hook(event,{runId:"1"});
    assert.equal(provider.defaultModel,"flux-q4");
    assert.match(params.model,/^hardy-local\/flux-q4-[0-9a-f]{64}$/);
    assert.equal(params.deliveryMode,"review");assert.equal(params.image,"");assert.deepEqual(params.images,[]);
    const pending=provider.generateImage({model:params.model.split("/")[1],prompt:event.params.prompt});
    const [job]=q.forChat("conv-one","theo");
    assert.equal(job.state,"approved");assert.equal(q.forChat("conv-one","alex").length,0);
    q.control("conv-two","theo",job.id,"stop");assert.equal(q.forChat("conv-one","theo")[0].cancel,0);
    assert.deepEqual(Buffer.from(q.db.prepare("SELECT reference FROM image_requests WHERE id=?").get(job.id).reference),png);
    q.db.prepare("UPDATE image_requests SET output=?,state='complete' WHERE id=?").run(png,job.id);
    assert.deepEqual((await pending).images[0].buffer,png);
    const later=await hook({...event,toolCallId:"two",params:{...event.params,model:"hardy-local/sdxl-idle"}},{});
    assert.match(later.params.model,/sdxl-idle-/);
    const run=provider.generateImage({model:later.params.model.split("/")[1],prompt:"Later"});
    const [waiting]=q.forChat("conv-one","theo");assert.equal(waiting.state,"pending");
    assert.equal(q.control("conv-one","theo",waiting.id,"start")[0].state,"approved");
    q.control("conv-one","theo",waiting.id,"stop");await assert.rejects(run,/cancelled/i);
  } finally {
    q.close();if(old===undefined)delete process.env.HARDY_IMAGE_SHIFT_STATE;else process.env.HARDY_IMAGE_SHIFT_STATE=old;
    await rm(dir,{recursive:true,force:true});
  }
});

test("render controls bind recipes, receipt lookup and the native image request to the conversation",async()=>{
  const dir=await mkdtemp(path.join(tmpdir(),"image-controls-"));
  const previous=process.env.HARDY_IMAGE_SHIFT_STATE;
  process.env.HARDY_IMAGE_SHIFT_STATE=dir;
  const q=new ImageQueue(dir);
  try {
    let factory:any, hook:any, provider:any,chat="shared";
    registerLocalImages({
      registerTool(f:unknown){factory=f;},on(_:string,h:unknown){hook=h;},
      registerImageGenerationProvider(p:unknown){provider=p;}
    },async()=>({runtime:{localImageOwner:async()=>({chat,speaker:"alex",source:"turn"})}}));
    const [tool]=factory.create({assertInvocationCurrent(){}});
    const settings={quality:"high",seed:"18446744073709551615",cfg:5.5,steps:18,negative:"text overlay",sampler:"heun",
      scheduler:"karras",width:320,height:192,timeoutMs:2222000,batch_size:2};
    const prepared=(await tool.execute("a",{action:"prepare",settings})).details;
    const event={toolName:"image_generate",toolCallId:"original",params:{model:prepared.model,prompt:"test"}};
    const {params}=await hook(event,{});
    assert.equal(params.timeoutMs,2222000);
    assert.match(prepared.model,/flux-q4-recipe-/);
    const fallback=(await tool.execute("b",{action:"prepare",settings:{model:"sdxl",device:"cpu"}})).details;
    const cpu=await hook({...event,toolCallId:"cpu",params:{model:fallback.deferredModel,prompt:"cpu"}},{});
    assert.match(cpu.params.model,/sdxl-idle-/);
    assert.deepEqual(JSON.parse(q.db.prepare("SELECT options FROM image_requests WHERE id=?").get(cpu.params.model.split("-").at(-1)).options),{model:"sdxl",device:"cpu"});
    const job=params.model.split("-").at(-1);
    assert.deepEqual(JSON.parse(q.db.prepare("SELECT options FROM image_requests WHERE id=?").get(job).options),settings);
    assert.ok(provider.capabilities.generate.supportsSize);
    assert.ok(provider.capabilities.output.qualities.includes("high"));
    q.db.prepare("INSERT INTO image_render_receipts VALUES(?,?,?,?)").run(job,chat,1,JSON.stringify({sampling:{seed:settings.seed}}));
    assert.deepEqual((await tool.execute("b",{action:"inspect"})).details,{jobId:job,sampling:{seed:settings.seed}});
    q.db.prepare("INSERT INTO image_node_catalog VALUES(?,?)").run("LocalNode",'{"input":{"required":{"custom":["FLOAT"]}}}');
    assert.deepEqual((await tool.execute("c",{action:"describe",node:"LocalNode"})).details.input.required.custom,["FLOAT"]);
    chat="different";
    assert.ok((await hook(event,{})).block);
    await assert.rejects(tool.execute("d",{action:"inspect",jobId:job}),/No completed render receipt/);
  } finally {
    q.close();
    if(previous===undefined)delete process.env.HARDY_IMAGE_SHIFT_STATE; else process.env.HARDY_IMAGE_SHIFT_STATE=previous;
    await rm(dir,{recursive:true,force:true});
  }
});

test("assistant history distinguishes failed tool markup from quoted code and keeps human prose",()=>{
  const call="<tool_call>\n<function=write>\n<parameter=content>\nprivate draft\n</parameter>\n</function>\n</tool_call>";
  const failure="The tool request was returned as text and did not run.";
  assert.equal(displayAssistantReply("Filing now:"+call+call),failure);
  assert.equal(displayAssistantReply(call),failure);
  assert.equal(displayAssistantReply("Update.\n"+call.slice(0,-21)),"Update.\n"+failure);
  const example="~~~xml\n"+call+"\n~~~";
  assert.equal(displayAssistantReply(example),example);
  assert.equal(displayAssistantReply("> "+call),"> "+call);
  assert.equal(displayAssistantReply("Use "+call+" here."),"Use "+call+" here.");
  assert.equal(displayAssistantReply("## **Done**\n- **Mail** is \x60ready\x60.\n[View](https://example.test/log)"),"Done\n• Mail is ready.\n[View](https://example.test/log)");
  const code="\x60a_b.execute()\x60\n\x60\x60\x60python\n## hello\nx ** 4\n\x60\x60\x60";
  assert.equal(displayAssistantReply(code),code);
});
