"""Exercise the installed local renderer against disposable fixtures, without delivery."""
import io,subprocess,json,sys,tempfile,time,threading,os
from pathlib import Path
rt,src,out=map(Path,sys.argv[1:4])
out.mkdir(exist_ok=True)
sys.path.insert(0,str(src/'services/household-control/image-shift'))
from worker import engine
from PIL import Image, ImageDraw, ImageStat
def mem():
 return [int(n) for n in subprocess.check_output(['nvidia-smi','--query-gpu=memory.free','--format=csv,noheader,nounits']).split()]
stop=threading.Event()
samples=[mem()]
def poll():
 while not stop.wait(1):samples.append(mem())
threading.Thread(target=poll,daemon=True).start()
ref=Image.new("RGB",(768,512),"#fffbed")
d=ImageDraw.Draw(ref)
d.ellipse((575,36,700,160),fill="#ffdc13",outline="brown",width=4)
d.line([(0,420),(130,392),(254,424),(413,400),(540,418),(768,380)],fill="green",width=13)
d.polygon([(98,235),(345,220),(351,401),(99,393)],fill="#64c5f5",outline="black",width=7)
d.polygon([(60,246),(221,90),(375,226)],fill="#ee4135",outline="black",width=7)
d.rectangle((180,308,230,398),fill="brown",outline="black",width=4)
d.rectangle((268,277,311,321),fill="yellow",outline="black",width=5)
buf=io.BytesIO();ref.save(buf,format="PNG")
cases=[
 ("sign",'A clean vintage travel poster of one red canoe on a calm blue lake below two green pine trees and a rising yellow sun. Across the top the exact word "HARDY" is printed in bold white uppercase lettering, no other text. Screen print, crisp edges.',None,dict(steps=22,width=1024,height=1024,seed=2026)),
 ("drawing","Whimsical watercolor illustration of a tiny blue cottage with a steep red roof, brown door, warm yellow window on the left, rolling green hills and a big golden sun in the upper right, textured paper, cozy storybook",buf.getvalue(),dict(steps=22,denoise=0.69,seed=306)),
 ("fallback","A red canoe on a lake below pine trees, landscape photograph",None,dict(model="sdxl",steps=4,width=512,height=512,seed=205))]
report={}
with tempfile.TemporaryDirectory() as temp, engine(rt,Path(temp),6) as worker:
 nodes=json.loads(worker.request('/object_info',limit=None))
 print('catalog',len(nodes),flush=True)
 for name in ('UnetLoaderGGUF','DualCLIPLoaderGGUF','FluxGuidance','VAELoader'):
  assert name in nodes,name
 for name,prompt,ref,settings in cases:
  if name not in sys.argv[4:]:continue
  start=time.time();n=len(samples)
  files,receipt=worker.render_job(prompt,ref,settings)
  img=Image.open(io.BytesIO(files[0])).convert('RGB')
  assert max(ImageStat.Stat(img).stddev)>12
  img.thumbnail((512,512));img.save(out/(name+'.png'))
  report[name]=dict(seconds=round(time.time()-start,2),startFreeMiB=samples[n-1],minFreeMiB=list(map(min,zip(*samples[n-1:]))),outputs=receipt['outputs'])
  print(report[name],flush=True)
  (out/'renders.json').write_text(json.dumps(report,indent=2))
stop.set()
