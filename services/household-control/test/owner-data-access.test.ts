import test from "node:test";
import assert from "node:assert/strict";
import {mkdtemp,mkdir,readFile,symlink,writeFile} from "node:fs/promises";
import path from "node:path";
import {tmpdir} from "node:os";
import {NativeDataFiles} from "../src/domains/memory/data-files.ts";
import {MemoryDomain} from "../src/domains/memory/index.ts";
import {ArtifactStore} from "../src/platform/artifacts.ts";
import {createReceiptCaptureRoutes} from "../src/client-views/receipt-capture.ts";
import {documentFiles} from "../src/domain-runtime/document-files.ts";
import type {NativeDomainContext} from "../src/domains/native-contracts.ts";
const context:NativeDomainContext={profileId:"alex",agentId:"main",sessionKey:"session",conversationId:"chat",audience:"private",allowedScopes:["personal","household"],authorizedAttendees:[],ownerAutonomy:true,assertCurrent(){}};
async function fixture(t:any){
 const root=await mkdtemp(path.join(tmpdir(),"hardy-owner-data-")),workspace=path.join(root,"workspace"),vault=path.join(root,"wiki"),sharedVault=path.join(root,"shared-wiki");
 await Promise.all([workspace,vault,sharedVault].map(p=>mkdir(p,{recursive:true})));
 const files=new NativeDataFiles({vaults:{main:vault,household:sharedVault},workspaces:{main:workspace}});
 const read=(args:any,c=context)=>files.execute("household_memory_files_read",{scope:"personal",store:"knowledge",...args},"main","personal",c);
 const write=(args:any,c=context)=>files.execute("household_memory_files_write",{operationId:"owner-data-operation",scope:"personal",store:"knowledge",...args},"main","personal",c);
 return {root,workspace,vault,sharedVault,files,read,write};
}
test("owner can create arbitrary data types, edit exact values, browse and rewrite preserved originals",async t=>{
 const f=await fixture(t),lookup="new-type/intake.md";
 await f.write({path:lookup,action:"write",content:"# Intake\n3 cups flour\n6 tbsp butter\n"});
 const before:any=await f.read({action:"read",path:lookup});
 const edited:any=await f.write({path:lookup,action:"replace",oldText:"6 tbsp butter",newText:"6 tbsp butter (usually 3–4 tbsp)",expectedSha256:before.sha256});
 assert.equal((await f.read({action:"read",path:lookup}) as any).content,"# Intake\n3 cups flour\n6 tbsp butter (usually 3–4 tbsp)\n");
 assert.equal((await f.read({action:"read",path:edited.historyPath}) as any).content,before.content);
 await f.write({path:edited.historyPath,action:"append",content:"Original copy can be edited too.\n"});
 assert.match((await f.read({action:"read",path:edited.historyPath}) as any).content,/Original copy can be edited too/);
 const listing:any=await f.read({action:"list",path:"new-type"});assert.equal(listing.entries[0].name,"intake.md");
 await assert.rejects(f.write({path:lookup,action:"write",content:"stale",expectedSha256:before.sha256}),{code:"data_revision_conflict"});
 const removed:any=await f.write({path:lookup,action:"remove"});assert(removed.historyPath);await assert.rejects(f.read({action:"read",path:lookup}),{code:"data_file_not_found"});
});
test("owner file access covers notes, sources, canonical lists and shared Knowledge",async t=>{
 const f=await fixture(t);
 for(const store of ["notes","sources","lists"]){
  const filename=store==="lists"?"LISTS.md":"custom.md";
  await f.write({store,path:filename,action:"write",content:"editable "+store});
  assert.equal((await f.read({store,path:filename,action:"read"}) as any).content,"editable "+store);
 }
 await f.files.execute("household_memory_files_write",{scope:"household",store:"knowledge",path:"custom.md",action:"write",content:"shared",operationId:"shared-data-edit"},"household","household",context);
 assert.equal(await readFile(path.join(f.sharedVault,"custom.md"),"utf8"),"shared");
});
test("data files keep secret/identity paths and other audiences outside the owner data capability",async t=>{
 const f=await fixture(t);for(const lookup of ["../credentials","/etc/passwd","a/../../secret","a\\secret"])
  await assert.rejects(f.write({path:lookup,action:"write",content:"bad"}),{code:"data_path_invalid"});
 await assert.rejects(f.write({store:"lists",path:"openclaw.json",action:"write",content:"bad"}),{code:"data_path_invalid"});
 await assert.rejects(f.write({path:"any.md",action:"write",content:"bad"},{...context,ownerAutonomy:false}),{code:"owner_data_access_required"});
 const outside=path.join(f.root,"outside");await mkdir(outside);await symlink(outside,path.join(f.vault,"escape"));
 await assert.rejects(f.write({path:"escape/bad.md",action:"write",content:"bad"}),{code:"data_path_invalid"});
 await f.write({path:"cancelled.md",action:"write",content:"before"});
 await assert.rejects(f.write({path:"cancelled.md",action:"write",content:"after"},{...context,assertCurrent(){throw Error("cancelled");}}),/cancelled/);
 assert.equal((await f.read({path:"cancelled.md",action:"read"}) as any).content,"before");
});
test("normal owner memory tools include arbitrary native page types while scoped users retain their corpus",async()=>{
 const rpc:any={async request(method:string,params:any){if(method==="wiki.search")return [{path:"concepts/new-type.md",id:"concept.new-type"}];if(method==="wiki.get")return {path:"concepts/new-type.md",content:"new data",truncated:false};throw Error(method);}};
 const sources:any={async save(){throw Error("unused");},async read(){throw Error("unused");}};
 const memory=new MemoryDomain({enabled:true},rpc,sources);
 assert.equal((await memory.execute("household_memory_search",{scope:"personal",query:"new data"},context) as any).result.length,1);
 assert.equal((await memory.execute("household_memory_get",{scope:"personal",lookup:"concept.new-type"},context) as any).result.content,"new data");
 assert.equal((await memory.execute("household_memory_search",{scope:"personal",query:"new data"},{...context,ownerAutonomy:false}) as any).result.length,0);
});
test("owner document access reads and revises prior-conversation originals without deleting earlier bytes",async t=>{
 const root=await mkdtemp(path.join(tmpdir(),"hardy-file-revisions-")),artifacts=new ArtifactStore({root});await artifacts.initialize();
 const principal={profileId:"alex",canReadHousehold:true};
 const old=await artifacts.put({ownerProfileId:"alex",conversationId:"earlier-chat",taskId:"earlier-task",audience:"private"},principal,{bytes:Buffer.from("original"),filename:"intake.txt",mimeType:"text/plain",kind:"input"});
 const options={artifacts,principal,scope:{ownerProfileId:"alex",conversationId:"current-chat",taskId:"current-task",audience:"private" as const},workshop:{ownerProfileId:"alex",image:"test",dataRoot:root,sandboxRoot:root},assertCurrent(){}};
 const read:any=await documentFiles("documents.files_read",{artifactId:old.id},options);assert.equal(read.content,"original");
 const saved:any=await documentFiles("documents.files_write",{artifactId:old.id,content:"edited",operationId:"revise-original-01"},options);
 assert.equal(saved.previousArtifactId,old.id);assert.equal((await artifacts.read(saved.artifact.id,principal)).bytes.toString(),"edited");
 assert.equal((await artifacts.read(old.id,principal)).bytes.toString(),"original");
 const list:any=await documentFiles("documents.files_read",{query:"intake"},options);assert.equal(list.items.length,2);
 await assert.rejects(documentFiles("documents.files_write",{content:"bad",operationId:"no-authority"},{...options,workshop:undefined}),{code:"owner_data_access_required"});
});

test("shared notes/lists reuse the capture store while shared sources use the neutral memory workspace",async()=>{
 const root=await mkdtemp(path.join(tmpdir(),"hardy-shared-data-")),main=path.join(root,"agent/main"),neutral=path.join(root,"native-profiles/knowledge"),vault=path.join(root,"wiki");
 await Promise.all([main,neutral,vault].map(p=>mkdir(p,{recursive:true})));
 const files=new NativeDataFiles({workspaces:{main,household:neutral},captureWorkspaces:{main},vaults:{household:vault}});
 for(const store of ["notes","lists","sources"]){
  await files.execute("household_memory_files_write",{scope:"household",store,path:store==="lists"?"LISTS.md":"example.md",action:"write",content:"shared "+store,operationId:"shared-file-"+store},"household","household",context);
 }
 assert.equal(await readFile(path.join(root,"agent/shared/household/notes/example.md"),"utf8"),"shared notes");
 assert.equal(await readFile(path.join(root,"agent/shared/household/LISTS.md"),"utf8"),"shared lists");
 assert.equal(await readFile(path.join(neutral,"memory/household-sources/example.md"),"utf8"),"shared sources");
});

test("owner can create, correct and remove existing-app household finance entries without OCR or a review ceremony",async()=>{
 const root=await mkdtemp(path.join(tmpdir(),"hardy-existing-finance-")),artifacts=new ArtifactStore({root:path.join(root,"artifacts")});await artifacts.initialize();
 let extractionCalls=0;const routes=createReceiptCaptureRoutes({databasePath:path.join(root,"household-finances/ledger.sqlite"),artifacts,documents:{async extract(){extractionCalls++;throw Error("unexpected OCR");}} as any,uplift:{} as any,assertCurrent(){}});
 try{
  const scope={conversationId:"owner-chat",taskId:"owner-task"},current=()=>{};
  const first:any=await routes.dataWrite("alex",{operationId:"finance-create-record",summary:{vendor:"Example store",date:"2026-11-29",currency:"USD",totalMinor:1234}},scope,current);
  assert.equal(first.capture.totalMinor,1234);assert.equal(extractionCalls,0);
  const revised:any=await routes.dataWrite("alex",{operationId:"finance-correct-record",captureId:first.capture.id,summary:{vendor:"Example store",date:"2026-11-29",currency:"USD",totalMinor:2345}},scope,current);
  assert.equal(routes.dataRead("alex",{captureId:first.capture.id},current).capture!.totalMinor,2345);
  const history=await artifacts.read(revised.historyArtifactId,{profileId:"alex",canReadHousehold:true});assert.equal(JSON.parse(history.bytes.toString()).total_minor,1234);
  const removed:any=await routes.dataWrite("alex",{operationId:"finance-remove-record",captureId:first.capture.id,action:"remove"},scope,current);
  assert(removed.historyArtifactId);assert.equal(routes.dataRead("alex",{},current).captures!.length,0);
 }finally{routes.close();}
});
