import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {ConnectionsService} from '../src/connections/service.ts';
import {BitwardenConnectionsVault} from '../src/connections/vault.ts';
import type {ConnectionRecord,GoogleAuthorization,GoogleProvider} from '../src/connections/contracts.ts';

test('real vault adapter and Python bridge replace an existing OAuth grant instead of replaying create',async()=>{
 const root=await mkdtemp(path.join(tmpdir(),'oauth-vault-upgrade-'));
 try{
  const helper=path.join(root,'helper.py'),bridge=path.resolve(import.meta.dirname,'../../../tools/bitwarden-connections.py');
  await writeFile(helper,`import json,sys,os,runpy
from pathlib import Path
from types import SimpleNamespace as S
from uuid import UUID,uuid4
from datetime import datetime,timezone
bridge=runpy.run_path(${JSON.stringify(bridge)})
state=Path(__file__).with_name('sdk-state.json')
data=json.loads(state.read_text()) if state.exists() else {'items':[],'creates':0,'updates':0}
class Client:
 def auth(self):return self
 def login_access_token(self,*args):return S(success=True)
 def projects(self):return S(get=lambda project:S(data=S(id=UUID(project),organization_id=UUID('00000000-0000-4000-8000-000000000001'))))
 def secrets(self):return self
 def list(self,org):return S(data=S(data=[S(id=UUID(i['id']),key=i['key']) for i in data['items']]))
 def get(self,identifier):
  i=next(i for i in data['items'] if i['id']==identifier)
  return S(data=S(**{**i,'id':UUID(i['id']),'organization_id':UUID(i['organization_id']),'project_id':UUID(i['project_id']),'revision_date':datetime.now(timezone.utc)}))
 def create(self,org,key,value,note,projects):
  identifier=str(uuid4());data['creates']+=1;data['items'].append(dict(id=identifier,organization_id=str(org),project_id=str(projects[0]),key=key,value=value,note=note));return S(data=S(id=UUID(identifier)))
 def update(self,org,identifier,key,value,note,projects):
  i=next(i for i in data['items'] if i['id']==identifier);assert i['key']==key and i['note']==note and i['organization_id']==org and i['project_id']==str(projects[0]);i['value']=value;data['updates']+=1;return S(success=True)
result=bridge['execute'](json.load(sys.stdin),os.environ,lambda *_:Client())
state.write_text(json.dumps(data));state.chmod(0o600)
print(json.dumps(result))
`,{mode:0o600});
  const vault=new BitwardenConnectionsVault({stateRoot:path.join(root,'protected'),pythonPath:'/usr/bin/python3',scriptPath:helper,apiUrl:'https://api.example.invalid',identityUrl:'https://identity.example.invalid'});
  await vault.bootstrap({accessToken:'fixture-machine-token',organizationId:'00000000-0000-4000-8000-000000000001',projectId:'00000000-0000-4000-8000-000000000002'});
  const rows=new Map<string,ConnectionRecord>();let auth:GoogleAuthorization,exchanges=0;
  const google:GoogleProvider={authorizationUrl:async value=>{auth=value;return 'https://accounts.google.com/?state='+value.state;},exchange:async value=>({email:value.expectedEmail,accountId:'fixture-account',scopes:value.scopes,refreshToken:'fixture-refresh-'+(++exchanges)}),refresh:async()=>({accessToken:'fixture-access'}),read:async()=>({}),revoke:async()=>{}};
  const service=new ConnectionsService({store:{removeDisconnected:(owner,id)=>rows.get(id)?.ownerProfileId===owner && rows.get(id)?.status==="disconnected" && rows.delete(id),list:owner=>[...rows.values()].filter(x=>x.ownerProfileId===owner),get:(owner,id)=>rows.get(id)?.ownerProfileId===owner?rows.get(id):undefined,save:r=>{rows.set(r.id,r);}},vault,google,securityReady:()=>true});
  await service.configureGoogle('owner',{operationId:'real-vault-config-001',clientId:'fixture.apps.googleusercontent.com',clientSecret:'fixture-client-secret',redirectUri:'http://localhost:8787/oauth2/callback'},()=>{});
  async function connect(preset:string,operationId:string){const start=await service.startGoogle('owner',{preset,operationId,label:'Fixture',expectedEmail:'owner@example.invalid'},()=>{});return service.completeGoogle('owner',{flowId:start.flowId,callbackUrl:'http://localhost:8787/oauth2/callback?state='+auth!.state+'&code=fixture-code'},()=>{});}
  const initial=await connect('calendar_read','real-vault-read-001'),before=JSON.parse(await readFile(path.join(root,'sdk-state.json'),'utf8'));
  const upgraded=await connect('calendar_manage','real-vault-write-001'),after=JSON.parse(await readFile(path.join(root,'sdk-state.json'),'utf8'));
  assert.equal(upgraded.connection.id,initial.connection.id);assert.equal(Object.values(upgraded.connection.permissions!).includes('write'),true);assert.equal(after.creates,before.creates);assert.equal(after.updates,1);
  assert.equal(JSON.parse(after.items.find((x:any)=>x.key===upgraded.connection.id).value).refreshToken,'fixture-refresh-2');
  assert.doesNotMatch(JSON.stringify(await service.snapshot('owner')),/fixture-refresh|fixture-client-secret|secretId/);
 }finally{await rm(root,{recursive:true,force:true});}
});
