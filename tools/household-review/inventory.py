"""Reconcile installed release evidence with the local Git receiver, including rollback."""
import argparse
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import ssl
import time
import urllib.request
from releases import atomic,digest,inspect,publish


def load(path):
    return json.loads(Path(path).read_bytes())


def hashfile(path):
    with Path(path).open('rb') as stream:
        return hashlib.file_digest(stream,'sha256').hexdigest()


def observe(config, live):
    ref=Path(config['reference'])
    installed=Path(config['protected'])
    index=load(ref/'files.sha256.json')
    app={k.removeprefix('application/'):v for k,v in index.items() if k.startswith('application/')}
    for component,prefixes in [('household',('services/','plugins/','integrations/')),('web',('apps/hardy-home-web/',)),('application',('docs/','tools/','deploy/','config/','skills/','contracts/','README.md','.gitattributes','.gitignore','apps/kitchen-display/'))]:
        paths={k:v for k,v in app.items() if k.startswith(prefixes)}
        if not paths:raise ValueError('Empty release component '+component)
        # Real installed copies may have different line endings from the release reference.
        # Compare normalized content while retaining exact installed bytes in Git.
        files={}
        for name,expected in paths.items():
            rb=(ref/'application'/name).read_bytes()
            if digest(rb)!=expected:raise ValueError('Stale release index: '+name)
            body=(installed/name).read_bytes()
            if body.replace(b'\r\n',b'\n')!=rb.replace(b'\r\n',b'\n'):
                raise ValueError('Installed source differs: '+name)
            files[name]=digest(body)
        record=dict(component=component,build=digest(json.dumps(files,sort_keys=True).encode()),kind='installed source')
        if component=='household' and config.get('runtimeEndpoints'):
            check=hashlib.sha256()
            prefix='services/household-control/src/'
            for name in sorted(k for k in files if k.startswith(prefix) and k.endswith('.ts')):
                h=digest((installed/name).read_bytes().replace(b'\r\n',b'\n'))
                check.update((name[len(prefix):]+'\0'+h+'\n').encode())
            for endpoint in config['runtimeEndpoints']:
                with urllib.request.urlopen(endpoint,context=tls(config),timeout=10) as response:
                    if json.load(response)['digest']!=check.hexdigest():raise ValueError('Running service differs from installed source')
            record.update(kind='running service',runtimeDigest=check.hexdigest())
        yield component,record,installed,files
    from phone_observation import current,served as check_apk
    receipt,p,files,source_commit=current(config)
    served=check_apk(receipt)
    name='android'
    record=dict(component=name,build=receipt['versionCode'],sourceRelease=source_commit,
                artifact=served,kind='published APK')
    yield name,record,p,files


def extras(config):
    native=Path(config['native'])
    gog=Path(config['gog'])
    return [dict(component='openclaw',build=load(native/'package.json')['version'],kind='installed package',
                 source='/reference/openclaw',entryDigest=hashfile(native/'openclaw.mjs')),
            dict(component='gog',build=subprocess.check_output([gog,'--version'],encoding='utf8',timeout=8).strip()[:200],
                 kind='brokered executable',artifact=hashfile(gog),adapter='services/household-control/src/domain-runtime/gog-runner.ts')]

def tls(config):
    ca=Path(config['ca']).read_bytes()
    return ssl.create_default_context(cadata=ca.decode() if ca.startswith(b'-----') else ca)


def refresh(cfg):
    obs=Path(cfg['observations']);obs.mkdir(exist_ok=True)
    with (obs/'.publisher.lock').open('a') as lock:
        fcntl.flock(lock,fcntl.LOCK_EX)
        checked=[]
        for name,record,root,files in observe(cfg,None):
            data=dict(record=record,root=str(root),files=files)
            out=obs/(name+'.json')
            if not out.exists() or load(out)!=data or inspect(cfg['repo'],record,root,files)['state']!='verified':
                publish(cfg['repo'],record,root,files)
                atomic(out,json.dumps(data,sort_keys=True).encode())
            atomic(obs/(name+'.status'),json.dumps(dict(state='verified',checkedAt=int(time.time()))).encode())
            checked.append(name)
        catalog=subprocess.check_output(['/opt/hardy-home-credentials/runtime/bin/node',str(Path(__file__).with_name('tool-catalog.mjs')),cfg['protected']],timeout=20)
        if not isinstance(json.loads(catalog),dict):raise ValueError('Tool catalog unavailable')
        atomic(obs/'tools.info',catalog)
        if cfg.get('phoneStages'):
            from android_release import catalog as signed_candidates
            atomic(obs/'signed-android.info',json.dumps(signed_candidates(cfg)).encode())
        atomic(obs/'runtime.info',json.dumps(dict(checkedAt=int(time.time()),components=extras(cfg))).encode())
        return checked


if __name__=='__main__':
    parser=argparse.ArgumentParser()
    parser.add_argument('config')
    cfg=load(parser.parse_args().config)
    try:
        print(json.dumps(refresh(cfg)))
        atomic(Path(cfg['observations'])/'status.info',json.dumps(dict(state='verified',checkedAt=int(time.time()))).encode())
    except Exception as e:
        atomic(Path(cfg['observations'])/'status.info',json.dumps(dict(state='source visibility pending',checkedAt=int(time.time()),reason=type(e).__name__)).encode())
        raise
