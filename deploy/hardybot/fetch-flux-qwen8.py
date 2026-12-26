from pathlib import Path
import hashlib,json,subprocess as sp,concurrent.futures as cf,time
root=Path('/mnt/hardyai-documents/jarvis-workshop/model-services/flux-strata-20261226')
root.mkdir(exist_ok=True,mode=0o700)
def meta(repo):
 return json.loads(sp.check_output(['curl','-fsS','--retry','3','https://huggingface.co/api/models/'+repo+'?blobs=true']))
items=[
('city96/FLUX.1-dev-gguf','flux1-dev-Q4_K_S.gguf'),
('city96/t5-v1_1-xxl-encoder-gguf','t5-v1_1-xxl-encoder-Q8_0.gguf'),
('comfyanonymous/flux_text_encoders','clip_l.safetensors'),
('auroraintech/flux-vae','ae.safetensors'),
*[('unsloth/Qwen4-35B-A3B-GGUF',f'UD-Q8_K_XL/Qwen4-35B-A3B-UD-Q8_K_XL-0000{i}-of-00002.gguf') for i in (1,2)]]
def sha(p):
 with p.open('rb') as f:return hashlib.file_digest(f,'sha256').hexdigest()
def run(row):
 repo,name=row
 d=meta(repo);lfs=next(i['lfs'] for i in d['siblings'] if i['rfilename']==name)
 if name=='ae.safetensors':assert lfs['sha256']==next(i['lfs']['sha256'] for i in meta('black-forest-labs/FLUX.1-dev')['siblings'] if i['rfilename']==name)
 dest=root/Path(name).name;tmp=dest.with_suffix('.part')
 url='https://huggingface.co/'+repo+'/resolve/'+d['sha']+'/'+name
 print(name,lfs['size'],flush=True)
 if not dest.exists():
  for attempt in range(6):
   if tmp.exists() and tmp.stat().st_size==lfs['size']:break
   rc=sp.call(['curl','-fsSL','--proto','=https','--retry','2','--connect-timeout','18','--speed-time','40','--speed-limit','10000','-C','-','-o',str(tmp),url])
   if rc==0:break
   time.sleep(5)
  assert tmp.stat().st_size==lfs['size'] and sha(tmp)==lfs['sha256'],name
  tmp.rename(dest)
 else:assert sha(dest)==lfs['sha256']
 (root/(dest.name+'.json')).write_text(json.dumps(dict(name=dest.name,url=url,sha256=lfs['sha256'],size=lfs['size'])))
 print('verified',name,flush=True)
with cf.ThreadPoolExecutor(4) as pool:list(pool.map(run,items))
