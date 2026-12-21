import test from "node:test";
import assert from "node:assert/strict";
import {generateKeyPairSync,randomUUID,sign} from "node:crypto";
import {HouseholdDatabase} from "../src/database.ts";
import {canonicalDeviceRequest,DeviceAuthenticator} from "../src/device-auth.ts";
import {SqliteHouseholdStore} from "../src/sqlite-household-store.ts";
import {MockHouseholdAgentAdapter} from "../src/mock-adapter.ts";
import {createHouseholdServer} from "../src/server.ts";
import {applySteering} from "../src/chat-steering.ts";

test("signed steering binds the speaker and run, orders corrections and handles late delivery",async t=>{
  const database=new HouseholdDatabase(":memory:"),db=database.domainConnection();
  const adapter=new MockHouseholdAgentAdapter([]),store=new SqliteHouseholdStore(database,adapter,{dispatcherEnabled:false});
  const server=createHouseholdServer({database,store,authenticator:new DeviceAuthenticator({database})});
  await new Promise<void>(resolve=>server.listen(0,"127.0.0.1",resolve));
  t.after(()=>server.shutdown());
  const chat=await store.createConversation(database.getProfile("alex")!,"Steer fixture",null,"household");
  function device(profileId:string){
    const key=generateKeyPairSync("ec",{namedCurve:"prime256v1"});
    const {deviceId}=database.claimInvitation({code:database.createInvitation(profileId).code,displayName:"Test",
      publicKeyDerBase64:key.publicKey.export({type:"spki",format:"der"}).toString("base64")})!;
    return async(resource:string,value?:unknown)=>{
      const path="/v1/conversations/"+chat.id+"/"+resource,method=value?"POST":"GET";
      const body=Buffer.from(value?JSON.stringify(value):""),nonce=randomUUID(),timestamp=String(Date.now());
      const signature=sign("sha256",Buffer.from(canonicalDeviceRequest({method,path,body,nonce,timestamp})),key.privateKey);
      const response=await fetch("http://127.0.0.1:"+(server.address() as any).port+path,{method,body:value?body:undefined,
        headers:{"content-type":"application/json","x-hardy-device-id":deviceId,"x-hardy-nonce":nonce,"x-hardy-timestamp":timestamp,
        "x-hardy-signature":signature.toString("base64")}});
      return {status:response.status,body:await response.json()};
    };
  }
  const alex=device("alex"),natasha=device("natasha"),source="steering-fixture",run="run-fixture";
  assert.equal((await alex("messages",{submissionId:source,text:"Start a synthetic task"})).status,202);
  db.prepare("UPDATE submissions SET status='running',run_id=? WHERE id=?").run(run,source);
  adapter.setRunState(chat,{status:"running",runId:run,updatedAt:new Date().toISOString()});
  assert.equal((await alex("messages")).body.steeringTarget,run);
  assert.equal((await natasha("messages")).body.steeringTarget,null);
  const first={operationId:"steering-test-one",runId:run,text:"Finish this batch first."};
  const send=(v:typeof first)=>alex("steer",v);
  assert.equal((await natasha("steer",first)).body.result.state,"ended");
  assert.equal((await send(first)).body.result.state,"waiting");
  assert.equal((await send(first)).body.result.state,"waiting");
  assert.equal((await send({...first,text:"conflicting retry"})).status,409);
  const second={...first,operationId:"steering-test-two",text:"Then show me the receipt."};
  assert.equal((await send(second)).body.result.state,"waiting");
  const messages=[{role:"assistant",content:"working"}];
  applySteering(db,chat.id,source,"different-run",messages);
  assert.equal(messages.length,1);
  applySteering(db,chat.id,source,run,messages);
  assert.deepEqual(messages.slice(1),[first,second].map(s=>({role:"user",name:"alex",content:s.text})));
  const otherMessages=[{role:"user",content:"Another task"},{role:"assistant",content:"working"}];
  applySteering(db,chat.id,"another-source","another-run",otherMessages);
  assert.equal(otherMessages.length,2);
  assert.equal((await send(first)).body.result.state,"received");
  const history=(await alex("messages")).body.messages.filter((m:any)=>m.steering);
  assert.deepEqual(history.map((m:any)=>[m.speakerId,m.text,m.steering]),[first,second].map(s=>["alex",s.text,"received"]));
  const late={...first,operationId:"steering-test-late"};
  assert.equal((await send(late)).body.result.state,"waiting");
  adapter.setRunState(chat,{status:"failed",runId:run,updatedAt:new Date().toISOString()});
  assert.equal((await alex("messages")).body.messages.find((m:any)=>m.id.endsWith(late.operationId)).steering,"ended");
  assert.equal((await send(late)).body.result.state,"ended");
  assert.equal((await send({...first,operationId:"steering-after-end"})).body.result.state,"ended");
  db.prepare("UPDATE submissions SET status='failed' WHERE id=?").run(source);
  assert.equal((await alex("messages")).body.steeringTarget,null);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM submissions WHERE conversation_id=?").get(chat.id)?.n,1);
});
