import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, writeFile, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { ArtifactStore } from "../src/platform/artifacts.ts";
import { workshopFileLinks,selectWorkshopContainer,sessionWorkshop } from "../src/domain-runtime/workshop-deliveries.ts";
import { buildWorkshopProfile } from "../src/platform/workshop-profile.ts";
import { verifyTaskArtifact } from "../src/task-flow/evidence.ts";
test("final file links are optional and do not require output folders, prefixes or publisher calls",()=>{
  assert.deepEqual(workshopFileLinks({content:[{type:"text",text:"[report](workshop:/workspace/project/report.md) [script](/workspace/library/tool.py) [same](sandbox:/workspace/project/report.md) [public](https://example.com)"}]}),["/workspace/project/report.md","/workspace/library/tool.py"]);
  assert.deepEqual(workshopFileLinks({content:[{type:"thinking",thinking:"[hidden](/workspace/hidden.txt)"}]}),[]);
});
function workshopRows(){
  const config={ownerProfileId:"alex",image:"sha256:fixture",dataRoot:"/data/lab",sandboxRoot:"/data/lab/sandboxes",skillsRoot:"/agent/home/skills"};
  const Mounts=buildWorkshopProfile(config).sandbox.docker.binds.map(bind=>{const [Source,Destination,mode]=bind.split(":");return{Type:"bind",Source,Destination,RW:mode==="rw"};});
  Mounts.push({Type:"bind",Source:config.sandboxRoot+"/workspace-fixture",Destination:"/workspace",RW:true});
  const key="agent:main:workspace:"+createHash("sha256").update("/agent/home").digest("hex").slice(0,32);
  const row={Id:"a".repeat(64),Image:config.image,State:{Running:true},Config:{Image:"workshop:current",Labels:{"openclaw.sandbox":"1","openclaw.sessionKey":key}},Mounts};
  return {row,config};
}
test("workshop routing tolerates native Git, skill and unrelated runtime mounts",()=>{
  const {row,config}=workshopRows();
  const target=sessionWorkshop(config,"/workspace")!;
  for(const [Type,Source,Destination,RW] of [
    ["bind","/agent/tmp/agent-git","/openclaw/git-tools",false],
    ["bind","/agent/skills","/workspace/.agents/skills",false],
    ["volume","/volumes/cache","/opt/cache",true],
  ] as const){
    row.Mounts.push({Type,Source,Destination,RW});
    assert.equal(selectWorkshopContainer([row],target),row.Id);
  }
  assert.equal(selectWorkshopContainer([row],{...target,image:"workshop:current"}),row.Id);
  for(const mutate of [(r:any)=>r.Image="other",(r:any)=>r.Config.Labels["openclaw.sessionKey"]="agent:other:fixture",
    (r:any)=>r.Mounts.shift(),(r:any)=>r.Mounts.find((m:any)=>m.Destination==="/workspace").Source="/data/lab/sandboxes/../artifacts"]){
    const bad=structuredClone(row);mutate(bad);assert.throws(()=>selectWorkshopContainer([bad],target));
  }
});
test("concurrent workshops route by native workspace identity, independent of order",()=>{
  const {row,config}=workshopRows();
  const other=structuredClone(row);other.Id="b".repeat(64);
  other.Mounts.at(-1)!.Source=config.sandboxRoot+"/workspace-other";
  other.Config.Labels["openclaw.sessionKey"]="agent:main:workspace:"+"f".repeat(32);
  const browser=structuredClone(row);browser.Id="c".repeat(64);browser.Image="browser";
  for(const rows of [[other,browser,row],[row,browser,other]]){
    assert.equal(selectWorkshopContainer(rows,sessionWorkshop(config)!),row.Id);
    assert.equal(selectWorkshopContainer(rows,sessionWorkshop(config,other.Mounts.at(-1)!.Source)!),other.Id);
    assert.throws(()=>selectWorkshopContainer(rows,config),{code:"workshop_workspace_ambiguous"});
  }
  assert.throws(()=>selectWorkshopContainer([other],sessionWorkshop(config)!),{code:"workshop_workspace_unavailable"});
  assert.throws(()=>selectWorkshopContainer([browser],config),{code:"workshop_image_unavailable"});
  assert.throws(()=>selectWorkshopContainer([],config),{code:"workshop_not_running"});
});
test("original storage stays separate from workshop mounts including ancestor and alias paths",async()=>{
  const base=await mkdtemp(path.join(tmpdir(),"workshop-alias-"));
  try{
    const root=path.join(base,"store"),alias=path.join(base,"alias");
    const store=new ArtifactStore({root});await store.initialize();
    await symlink(root,alias,"junction");
    for(const location of [root,base,alias,path.join(alias,"objects")])assert.equal(await store.overlapsStorage(location),true);
    assert.equal(await store.overlapsStorage(path.join(base,"store-copies")),false);
  }finally{await rm(base,{recursive:true,force:true});}
});
test("generated files exceed the model input buffer limit and download with actual integrity and owner scope",async()=>{
  const root=await mkdtemp(path.join(tmpdir(),"workshop-artifacts-"));
  try{
    const store=new ArtifactStore({root,maxBytes:1024}),owner={profileId:"alex",canReadHousehold:true};await store.initialize();
    const bytes=Buffer.alloc(32*1024*1024,45),scope={ownerProfileId:"alex",conversationId:"conversation-a",taskId:"conversation:conversation-a",audience:"private" as const};
    const meta=await store.importOutput(scope,owner,{filename:"large.bin",mimeType:"application/octet-stream",idempotencyKey:"native-file-a"},destination=>writeFile(destination,bytes),()=>{});
    assert.equal(meta.byteLength,bytes.length);await assert.rejects(()=>store.get(meta.id,{profileId:"another",canReadHousehold:true}));
    const download=await store.openDownload(meta.id,owner),digest=createHash("sha256");let count=0;for await(const chunk of download.stream){count+=chunk.length;digest.update(chunk);}
    assert.equal(count,bytes.length);assert.equal(digest.digest("hex"),meta.sha256);
    const proof=await verifyTaskArtifact({scope,principal:owner,assertCurrent(){}} as any,meta.id,store);
    assert.equal(proof.verified,true);assert.equal(proof.digest,meta.sha256);
    await assert.rejects(()=>store.importOutput(scope,owner,{filename:"link.txt",mimeType:"text/plain",idempotencyKey:"native-link-a"},destination=>symlink(path.join(root,"objects",meta.id,"content"),destination),()=>{}));
  }finally{await rm(root,{recursive:true,force:true});}
});
