#!/usr/bin/env python3
"""Optional repair of an existing Markdown triage batch's derived done/pending files."""
from pathlib import Path
import argparse,hashlib,json,os,re,tempfile

def fingerprint(path):return hashlib.sha256(path.read_bytes()).hexdigest() if path.is_file() else None
def reconcile(directory,apply=False):
    root=Path(directory).resolve();paths={name:root/rel for name,rel in {'queue':'queue.txt','results':'parts/done.md','done':'done_ids.txt','pending':'pending.txt'}.items()}
    before={name:fingerprint(path) for name,path in paths.items()}
    queue=list(dict.fromkeys(line.strip() for line in paths['queue'].read_text(encoding='utf8').splitlines() if line.strip()))
    if any(not re.fullmatch(r'[A-Za-z0-9_-]{1,128}',item) for item in queue):raise ValueError('Queue must contain one message ID per line')
    known=set(queue);saved=set()
    for line in paths['results'].read_text(encoding='utf8').splitlines():
        if line.lstrip().startswith('|'):
            item=line.strip().strip('|').split('|',1)[0].strip()
            if item in known:saved.add(item)
    done=[item for item in queue if item in saved];pending=[item for item in queue if item not in saved]
    if apply:
        if any(fingerprint(path)!=before[name] for name,path in paths.items()):raise RuntimeError('Batch changed while reading; retry from the current saved results')
        for name,items in [('done',done),('pending',pending)]:
            target=paths[name]
            fd,temporary=tempfile.mkstemp(prefix='.'+target.name+'-',dir=target.parent)
            try:
                with os.fdopen(fd,'w',encoding='utf8',newline='\n') as stream:stream.write(''.join(item+'\n' for item in items));stream.flush();os.fsync(stream.fileno())
                os.replace(temporary,target)
            finally:
                if os.path.exists(temporary):os.unlink(temporary)
    return {'queue':len(queue),'saved':len(done),'pending':len(pending),'applied':apply,'classificationsChanged':False,'mailboxChanged':False}
if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__);parser.add_argument('directory',type=Path);parser.add_argument('--apply',action='store_true');args=parser.parse_args()
    print(json.dumps(reconcile(args.directory,args.apply)))
