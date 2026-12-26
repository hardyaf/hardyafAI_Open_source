"""Offline file conversion only. Never start an inference engine here."""
import hashlib,json,os,subprocess as sp,time,sys
from pathlib import Path
st=Path('/home/codex/.local/share/hardy-strata/qwen4-release1')
d=Path('/mnt/hardyai-documents/jarvis-workshop/model-services/flux-strata-20261226')
os.umask(0o077)
assert os.geteuid()!=0
for _ in range(1100):
 if len(list(d.glob('Qwen4*.gguf.json')))==2:break
 time.sleep(5)
else:raise TimeoutError("Missing Q8 shard")
c=st/'control'
sys.path.insert(0,str(c))
from strata_control import qwen4_family as q
def convert(tool,*args):
 sp.run([c/'python/bin/python',c/'tools'/tool,*map(str,args)],cwd=c,check=True)
def sha(p):
 with p.open('rb') as f:return hashlib.file_digest(f,'sha256').hexdigest()
a,b=sorted(d.glob('Qwen4*.gguf'))
trunk=d/'trunk40.gguf';pack=d/'pack';profile=d/'expert-profile.bin'
convert('qwen4_split_gguf.py','--gguf',a,'--out',trunk)
convert('iq_pack.py','--gguf',trunk,'--out',pack,'--compat-bf16')
q.write_uniform_profile(profile)
old=(st/'main.json').read_bytes()
cfg=json.loads(old)
assert cfg['model_name']==q.model_key('UD-Q4_K_XL')
(d/'q4-original.json').write_bytes(old)
cfg['model_name']=q.model_key('UD-Q8_K_XL')
cfg['vision']['model']=str(trunk)
args=cfg['args']
for key,value in {'--pack':pack,'--native':trunk,'--native-dense-gguf':trunk,'--ple-gguf':b,'--expert-profile':profile,'--vram-reserve-mib':8960,'--layer-split':28}.items():
 args[args.index(key)+1]=str(value)
assert args[args.index('--max-context')+1]=='262144'
(d/'q8.json').write_text(json.dumps(cfg,indent=2)+'\n')
files=[trunk,b,profile,*sorted(f for f in pack.rglob('*') if f.is_file()),d/'q4-original.json',d/'q8.json']
sums={str(f.relative_to(d)):sha(f) for f in files}
(d/'prepared.json').write_text(json.dumps(sums,indent=2))
print('Prepared',cfg['model_name'],len(files),'files',flush=True)
