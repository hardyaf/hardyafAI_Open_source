"""Record an exact, locally retained Android source tree at packaging time."""
import argparse
import hashlib
import json
from pathlib import Path
import re
import subprocess
from releases import atomic,digest

def capture(repo,commit,root,output):
    if not re.fullmatch(r'[0-9a-f]{40}',commit):raise ValueError('Expected exact source revision')
    prefix='apps/hardy-home-android/'
    entries=subprocess.check_output(['git','-C',str(repo),'ls-tree','-rz',commit,'--',prefix]).split(b'\0')
    files={}
    for line in entries:
        if not line:continue
        meta,name=line.split(b'\t',1);mode,kind,oid=meta.split()
        if kind!=b'blob' or mode not in (b'100644',b'100755'):raise ValueError('Unexpected Android source entry')
        name=name.decode()
        path=root/name[len(prefix):]
        if not path.is_file() or path.is_symlink():raise ValueError(name)
        body=path.read_bytes()
        actual=subprocess.check_output(['git','-C',str(repo),'cat-file','blob',oid]).replace(b'\r\n',b'\n')
        if actual!=body.replace(b'\r\n',b'\n'):raise ValueError('Build source changed: '+name)
        files[name]=digest(body)
    if prefix+'app/build.gradle.kts' not in files:raise ValueError('Incomplete Android source')
    atomic(output,json.dumps(dict(commit=commit,files=files),sort_keys=True).encode())
if __name__=='__main__':
    p=argparse.ArgumentParser();p.add_argument('repo',type=Path);p.add_argument('commit');p.add_argument('android_root',type=Path);p.add_argument('output',type=Path)
    a=p.parse_args();capture(a.repo,a.commit,a.android_root,a.output)
