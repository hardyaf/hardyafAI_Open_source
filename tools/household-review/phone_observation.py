"""Select the signed APK that the existing LAN installer currently serves."""
import hashlib
import json
from pathlib import Path
import re
import os
import subprocess
import urllib.parse
import urllib.request
from releases import atomic,digest,regular_bytes


def load(path):
    return json.loads(regular_bytes(path,4*1024*1024))


def served(receipt):
    if not receipt.get('originalPhoneSignerMatched') or not receipt.get('verified'):
        raise ValueError('No signed publication evidence')
    u=urllib.parse.urlsplit(receipt['url'])
    if (u.scheme,u.hostname,u.port)!=('http','192.168.1.127',4318) or u.username or u.password:
        raise ValueError('Unexpected installer origin')
    class Direct(urllib.request.HTTPRedirectHandler):
        def redirect_request(self,*args):return None
    with urllib.request.build_opener(urllib.request.ProxyHandler({}),Direct()).open(receipt['url'],timeout=12) as response:
        actual=hashlib.file_digest(response,'sha256').hexdigest()
    if actual!=receipt['apkSha256']:raise ValueError('Published APK differs from served bytes')
    return actual


def current(cfg):
    initial=cfg['phone']
    seed=load(initial['receipt'])
    active=subprocess.check_output(['systemctl','--user','list-units','--type=service','--state=active','--plain','--no-legend','hardy-home-apk-*-download.service'],text=True,env=dict(os.environ,XDG_RUNTIME_DIR='/run/user/'+str(os.getuid())))
    units={line.split()[0] for line in active.splitlines() if line.strip()}
    if len(units)!=1:raise ValueError('APK installer identity unavailable')
    if seed['unit'] in units:
        return seed,Path(initial['source']),load(initial['files']),load(initial['sourceReceipt'])['commit']
    for path in sorted(Path(cfg['phoneStages']).glob('*/published-update.json'),reverse=True):
        if path.resolve()!=path:continue
        receipt=load(path)
        if receipt.get('unit') not in units:continue
        artifact=served(receipt)
        hints=Path(cfg['observations'])/'android.status'
        atomic(hints,json.dumps(dict(build=receipt['versionCode'],artifact=artifact,state='source visibility pending')).encode())
        release=load(path.parent/'source.json')
        spec=load(path.parent/'android-source.json')
        if spec['commit']!=release['commit'] or not re.fullmatch('[a-f0-9]{40}',spec['commit']):raise ValueError('Phone source revision differs')
        root=Path(cfg['observations'])/'android-source'/artifact
        files=spec['files'];prefix='apps/hardy-home-android/'
        if prefix+'app/build.gradle.kts' not in files:raise ValueError('Incomplete Android source')
        for name,expected in files.items():
            if not name.startswith(prefix) or Path(name).as_posix()!=name or '..' in Path(name).parts:raise ValueError('Unexpected Android source path')
            src=path.parent/'app'/name[len(prefix):]
            if src.resolve()!=src:raise ValueError('Unexpected Android source link')
            body=regular_bytes(src,8*1024*1024)
            if digest(body)!=expected:raise ValueError('Published phone source differs')
            dest=root/name;dest.parent.mkdir(exist_ok=True,parents=True)
            if not dest.exists():atomic(dest,body)
        return receipt,root,files,spec['commit']
    raise ValueError('Published phone receipt unavailable')
