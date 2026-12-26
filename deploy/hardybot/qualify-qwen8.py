"""One quiet-window Strata migration. The privileged part only restarts the fixed unit."""
from datetime import datetime
from pathlib import Path
from zoneinfo import ZoneInfo
import hashlib,json,os,sqlite3,subprocess as sp,sys,tempfile,time
from urllib.request import Request,urlopen

D=Path('/mnt/hardyai-documents/jarvis-workshop/model-services/flux-strata-20261226')
PROFILE=Path('/home/codex/.local/share/hardy-strata/qwen4-release1/main.json')
SOURCE=Path('/opt/hardy-home-credentials/source')
BASE='http://127.0.0.1:18768/v1/'
SMOKE=SOURCE/'deploy/hardybot/flux-smoke.py'
RESULT=D/'qualification.json'
JOURNAL=D/'trial.json'
ET=ZoneInfo('America/New_York')
Q4='qwen4-35b-a3b-ud-q4_k_xl'
Q8='qwen4-35b-a3b-ud-q8_k_xl'
ALIASES={'qwen4-35b-a3b','qwen4-35b-a3b-256k'}
def need(ok,msg):
    if not ok:raise RuntimeError(msg)
def sha(path):
    with path.open('rb') as f:return hashlib.file_digest(f,'sha256').hexdigest()
def stamp():return datetime.now(ET).isoformat()
def quiet(t):return 1<=t.hour<5
def atomic(path,body):
    with tempfile.NamedTemporaryFile(dir=path.parent,delete=False) as f:
        f.write(body);f.flush();os.fsync(f.fileno())
    os.replace(f.name,path)
def record(path,data):atomic(path,(json.dumps(data,indent=2)+'\n').encode())
def api(name,body=None,timeout=10):
    req=Request(BASE+name,data=json.dumps(body).encode() if body else None,headers={'Content-Type':'application/json'})
    with urlopen(req,timeout=timeout) as r:return json.load(r)
def models(expected):
    rows=api('models')['data']
    loaded=[r for r in rows if r.get('status',{}).get('value')=='loaded']
    ids=set(r['id'] for r in loaded)
    for r in loaded:ids.update(r.get('aliases',[]))
    need(ALIASES|{expected}<=ids,'Expected Strata aliases and canonical model')
    need(any(r['id']==expected and r.get('context_length')==262144 for r in loaded),'Missing 256K context')
    return sorted(ids)
def gpu():
    out=sp.check_output(['nvidia-smi','--query-gpu=index,memory.used,memory.free,utilization.gpu','--format=csv,noheader,nounits'],text=True)
    rows=[dict(zip(('index','usedMiB','freeMiB','busyPercent'),map(int,line.split(',')))) for line in out.splitlines()]
    need(len(rows)==2,'Expected two cards')
    return rows
def pending():
    for path,query in [
        (Path.home()/'.local/share/hardy-home/household-control.sqlite',"select count(*) from submissions where status in ('queued','dispatching','running') or recovery_required=1"),
        (Path('/var/lib/hardy-image-worker/requests.sqlite'),"select count(*) from image_requests where state in ('reserved','pending','approved','rendering','restoring')")]:
        with sqlite3.connect(path.as_uri()+'?mode=ro',uri=True) as db:
            if db.execute(query).fetchone()[0]:return True
    return False
def idle():
    if pending():return False
    script="""import {OpenClawAgentAdapter} from './src/openclaw-adapter.ts';
const a=new OpenClawAgentAdapter({url:process.env.OPENCLAW_GATEWAY_URL,token:process.env.OPENCLAW_GATEWAY_TOKEN});
try{await a.connected();const r=await a.client.request('cron.list',{limit:100});
 if(r.hasMore||r.jobs.some(j=>j.state?.runningAtMs||(j.enabled&&j.state?.nextRunAtMs<Date.now()+900000)))process.exitCode=3;
}finally{await a.close()}"""
    r=sp.run(['/opt/hardy-home-credentials/runtime/bin/node','--env-file='+str(Path.home()/'.config/hardy-home/control.env'),'--input-type=module','-e',script],cwd=SOURCE/'services/household-control',timeout=25,capture_output=True)
    return r.returncode==0 and not pending() and max(x['busyPercent'] for x in gpu())<10
def check_files():
    need(sha(D/'prepared.json')==sys.argv[2],'Q8 preparation changed')
    for name,digest in json.loads((D/'prepared.json').read_text()).items():
        need(sha(D/name)==digest,'Prepared artifact changed')
    before=json.loads((D/'q4-original.json').read_text())
    after=json.loads((D/'q8.json').read_text())
    need(before['model_name']==Q4 and after['model_name']==Q8,'Wrong quant')
    for k in ('aliases','exe','port','host','tokenizer','backend','gpu','qwen4_mtp'):
        need(before[k]==after[k],k+' changed')
    need(after['args'][after['args'].index('--max-context')+1]=='262144','Context changed')
    return after
def switch():
    if RESULT.exists():return 10
    need(not JOURNAL.exists(),'Previous trial interrupted')
    if not quiet(datetime.now(ET)) or not idle():return 11
    check_files()
    need(PROFILE.read_bytes()==(D/'q4-original.json').read_bytes(),'Current profile changed')
    report=dict(start=stamp(),prior=models(Q4),before=gpu(),status='testing',restore='q4-original.json')
    if not quiet(datetime.now(ET)) or not idle():return 11
    record(JOURNAL,report)
    atomic(PROFILE,(D/'q8.json').read_bytes())
    return 0
def complete(prompt,**fields):
    body=dict(model='qwen4-35b-a3b-256k',messages=[dict(role='user',content=prompt)],temperature=0,reasoning_effort='low',max_tokens=512,**fields)
    return api('chat/completions',body,timeout=480)
def qualify():
    report=json.loads(JOURNAL.read_text())
    report.update(loaded=models(Q8),loadedGpu=gpu(),context=262144)
    need(report['loadedGpu'][1]['freeMiB']>=7900,'Insufficient image headroom')
    record(JOURNAL,report)
    lines=['Ledger row '+str(i)+' crate '+str((i*617)%9989) for i in range(5000)]
    lines.insert(1832,'The unique pickup code for Lake Orion is FIR-72053.')
    result=complete('Read the entire inventory.\n'+'\n'.join(lines)+'\nReturn just the Lake Orion pickup code.')
    tokens=result['usage']['prompt_tokens']
    need(tokens>=32000 and 'FIR-72053' in result['choices'][0]['message']['content'],'Long-context recall')
    report.update(recallTokens=tokens,afterRecall=gpu())
    record(JOURNAL,report)
    tools=[dict(type='function',function=dict(name='inventory',description='Read a single bin for this warehouse.',parameters=dict(type='object',properties=dict(bin=dict(type='integer'),site=dict(type='string')),required=['bin','site'],additionalProperties=False)))]
    calls=0
    for site,key in [('north',47),('east',382),('south',51)]:
        r=complete(f'Call inventory once with site "{site}" and bin {key}. Do not answer in text.',tools=tools,tool_choice='auto')
        functions=r['choices'][0]['message']['tool_calls']
        need(len(functions)==1,'Tool count')
        f=functions[0]['function']
        need(f['name']=='inventory' and json.loads(f['arguments'])==dict(bin=key,site=site),'Malformed tool call')
        calls+=1
    report.update(validToolCalls=calls,preRender=gpu())
    record(JOURNAL,report)
    need(not pending(),'Household became active before coexistence trial')
    rt=D/'image-runtime'
    out=D/'q8-render'
    sp.run([rt/'venv/bin/python','-I','-B',SMOKE,rt,SOURCE,out,'sign'],check=True,timeout=220)
    report.update(render=json.loads((out/'renders.json').read_text()),afterRender=gpu(),loaded=models(Q8))
    need(min(report['render']['sign']['minFreeMiB'])>=512,'Low VRAM margin')
    need('OK' in complete('Reply with exactly OK.')['choices'][0]['message']['content'].upper(),'Chat failed after image')
    with urlopen('http://192.168.1.127:4317/ready',timeout=10) as r:v=json.load(r)
    need(v['ready'] and v['adapterStatus']['status']=='connected','Household readiness')
    record(RESULT,dict(report,status='deployed',finished=stamp()))
def restore():
    if RESULT.exists() or not JOURNAL.exists():return 10
    need(sha(D/'prepared.json')==sys.argv[2],'Invalid trial manifest')
    hashes=json.loads((D/'prepared.json').read_text())
    need(sha(PROFILE) in [hashes['q8.json'],hashes['q4-original.json']],'Newer profile present')
    need(sha(D/'q4-original.json')==hashes['q4-original.json'],'Invalid Q4 backup')
    atomic(PROFILE,(D/'q4-original.json').read_bytes())
    return 0
def publish():
    if not RESULT.exists():return
    stage=Path('/home/codex/hardybot_testing/tests/flux-strata-20261226')
    raw=(stage/'promotion/plan.json').read_bytes()
    plan=json.loads(raw)
    publisher=stage/'release_ticket.py'
    need(sha(publisher)==plan['helpers']['release_ticket.py'],'Publisher changed')
    report=json.loads(RESULT.read_bytes())
    record(stage/'qwen-check.json',dict(report,commit=plan['commit'],plan=hashlib.sha256(raw).hexdigest()))
    sp.run(['/usr/bin/python3','-I',publisher,stage,hashlib.sha256(raw).hexdigest()],check=True,timeout=140)
def supervise(recover=False):
    def user(action):
        return sp.run(['/usr/sbin/runuser','-u','codex','--','/usr/bin/python3','-I',str(Path(__file__).resolve()),action,sys.argv[2]],timeout=1080).returncode
    def restart():sp.run(['/usr/bin/systemctl','restart','hardy-strata.service'],timeout=265,check=True)
    if recover:
        rc=user('restore')
        if rc==10:
            need(user('publish')==0,'Receipt publication failed')
            return
        need(rc==0,'Restore failed')
        restart()
        need(user('confirm')==0,'Verify Q4 recovery')
        need(user('publish')==0,'Receipt publication failed')
        return
    need(quiet(datetime.now(ET)) and os.getenv('INVOCATION_ID'),'Requires scheduled quiet window')
    rc=user('switch')
    if rc in (10,11):return
    need(rc==0,'Preflight failed')
    restart()
    need(user('qualify')==0,'Q8 failed. ExecStopPost will restore Q4.')
if __name__=='__main__':
    os.umask(0o077)
    action=sys.argv[1]
    if action in ('run','recover'):
        need(os.geteuid()==0,'Requires timer service')
        supervise(action=='recover')
    else:
        need(os.geteuid()!=0,'Validation must use the service account')
        if action=='switch':sys.exit(switch())
        elif action=='restore':sys.exit(restore())
        elif action=='confirm':record(RESULT,dict(json.loads(JOURNAL.read_text()),status='rolled-back',restored=models(Q4),finished=stamp()))
        elif action=='publish':publish()
        elif action=='qualify':qualify()
        elif action=='check':check_files();print(models(Q4),gpu(),pending())
        else:raise ValueError(action)
