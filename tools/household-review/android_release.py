"""Approve and publish an original-signer APK from the existing local signing workflow."""
import json
import os
from pathlib import Path
import re
import subprocess
import sys
from inventory import hashfile
from phone_observation import current,served
from releases import atomic,digest,revision,run
import legacy_phone_publish as installer

PREFIX='apps/hardy-home-android/'


def eligible(stage,expected_files):
    proof=json.loads((stage/'signing/signing-verification.json').read_bytes())
    artifact=Path(proof['apk'])
    if artifact.parent!=stage/'signing' or artifact.resolve()!=artifact or not re.fullmatch(r'HardyHome-[0-9A-Za-z.-]+\.apk',artifact.name):
        raise ValueError('Unexpected signed artifact')
    if not all(proof.get(k) is True for k in ('originalPhoneSignerMatched','verified','payloadUnchanged','alignmentPassed','zipIntegrityPassed')):
        raise ValueError('Signed package verification pending')
    checks=json.loads((stage/'android.json').read_bytes())
    if checks.get('lintErrors')!=0 or not checks['units']['tests'] or any(checks['units'].get(k,1) for k in ('failures','errors','skipped')):
        raise ValueError('Android checks pending')
    if hashfile(artifact)!=proof['apkSha256'] or proof['signerSha256']!=installer.CERTIFICATE:
        raise ValueError('Signed package differs')
    sdk=Path.home()/'.openclaw/tools/android'
    tools=sdk/'sdk/build-tools/36.0.0'
    verification=subprocess.check_output([sdk/'jdk17/bin/java','-jar',tools/'lib/apksigner.jar','verify','--verbose','--print-certs',artifact],text=True,timeout=60)
    if ('Signer #1 certificate SHA-256 digest: '+installer.CERTIFICATE) not in verification or 'Number of signers: 1' not in verification:
        raise ValueError('Incorrect APK certificate')
    package=subprocess.check_output([tools/'aapt','dump','badging',artifact],text=True,timeout=30).splitlines()[0]
    if not package.startswith("package: name='family.hardy.home' versionCode='"+str(proof['versionCode'])+"' "):
        raise ValueError('Android package identity differs')
    for name,sha in expected_files.items():
        if not name.startswith(PREFIX) or Path(name).as_posix()!=name or '..' in Path(name).parts:
            raise ValueError('Unexpected Android source')
        src=stage/'app'/name[len(PREFIX):]
        if src.resolve()!=src or not src.is_file() or hashfile(src)!=sha:raise ValueError('Signed build source changed')
    return proof


def catalog(cfg):
    seed=json.loads(Path(cfg['phone']['receipt']).read_bytes())
    directory=Path(cfg['phoneStages'])
    result={}
    for stage in sorted(directory.iterdir()):
        if not re.fullmatch('[a-z0-9][a-z0-9-]+',stage.name) or stage.resolve()!=stage:continue
        capture=stage/'android-source.json'
        proof_path=stage/'signing/signing-verification.json'
        if not proof_path.is_file():continue
        if not capture.is_file():
            # Only the backfilled build has independent historical acceptance evidence.
            if stage!=Path(seed['apk']).parent.parent:continue
            files=json.loads(Path(cfg['phone']['files']).read_bytes())
        else:files=json.loads(capture.read_bytes())['files']
        proof=eligible(stage,files)
        shas={}
        for name in files:
            b=(stage/'app'/name[len(PREFIX):]).read_bytes()
            shas[name]=digest(b if b'\x00' in b else b.replace(b'\r\n',b'\n'))
        result[proof['apkSha256']]=dict(stage=stage.name,version=proof['versionCode'],files=shas)
    return result


def prepare(repo,branch,artifact,observations,plans):
    if not re.fullmatch('review/[A-Za-z0-9_-]+',branch) or not re.fullmatch('[a-f0-9]{64}',artifact):
        raise ValueError('Invalid release selection')
    head=revision(repo,'refs/heads/'+branch);base=revision(repo,'refs/heads/base')
    if not head:raise ValueError('Missing proposal branch')
    run(repo,'merge-base','--is-ancestor',base,head)
    changed=run(repo,'diff','--name-only','-z',base,head).decode().split('\0')[:-1]
    if any(not name.startswith(PREFIX) for name in changed):raise ValueError('Android release contains unrelated changes')
    entry=json.loads((Path(observations)/'signed-android.info').read_bytes()).get(artifact)
    if not entry:raise ValueError('Matching original-signer APK has not reached the signing intake')
    names=run(repo,'ls-tree','-rz','--name-only',head,'--',PREFIX).decode().split('\0')[:-1]
    if set(names)!=set(entry['files']):raise ValueError('Signed source file set differs from the proposal')
    for name in names:
        b=run(repo,'show',head+':'+name)
        if digest(b if b'\x00' in b else b.replace(b'\r\n',b'\n'))!=entry['files'][name]:raise ValueError('Signed app source differs: '+name)
    raw=json.dumps(dict(kind='signed-apk-v1',target='android',revision=head,base=base,artifact=artifact,stage=entry['stage'],version=entry['version']),sort_keys=True).encode()
    key=digest(raw);atomic(Path(plans)/(key+'.json'),raw)
    return dict(digest=key,revision=head,target='android')


def publish(cfg,plan):
    if os.geteuid()==0:raise ValueError('Android publication runs under the existing installer account')
    os.environ['XDG_RUNTIME_DIR']='/run/user/'+str(os.getuid())
    if plan.get('kind')!='signed-apk-v1' or not re.fullmatch('[a-z0-9][a-z0-9-]+',plan['stage']):raise ValueError('Invalid Android release')
    stage=Path(cfg['phoneStages'])/plan['stage']
    published=stage/'published-update.json'
    if published.is_file():
        receipt=json.loads(published.read_bytes())
        if receipt.get('apkSha256')==plan['artifact'] and receipt.get('versionCode')==plan['version'] and installer.active(receipt['unit']):
            if served(receipt)!=plan['artifact']:raise ValueError('Published release differs')
            return
    old,_,_,_=current(cfg)
    capture=stage/'android-source.json'
    files=json.loads(capture.read_bytes())['files'] if capture.exists() else json.loads(Path(cfg['phone']['files']).read_bytes())
    if 'sourceDigest' in plan and hashfile(capture)!=plan['sourceDigest']:raise ValueError('Approved Android source manifest differs')
    proof=eligible(stage,files)
    if proof['apkSha256']!=plan['artifact'] or proof['versionCode']!=plan['version']:raise ValueError('Signed release differs')
    if served(old)==plan['artifact']:return
    installer.APK=Path(proof['apk']);installer.SIGNING=stage/'signing'
    installer.UNIT='hardy-home-apk-reviewed-'+plan['artifact'][:12]+'-download.service'
    if hashfile(installer.DELIVER)!=installer.DELIVER_SHA:raise ValueError('Delivery helper changed')
    prior=Path(old['apk'])
    installer.verify_unit(old['unit'],prior.parent,prior)
    url=installer.prepare_route()
    installer.stop(old['unit'])
    try:
        installer.start(installer.UNIT,installer.SIGNING,installer.APK)
        installer.verify_download(url,proof)
        atomic(stage/'published-update.json',json.dumps(dict(proof,url=url,unit=installer.UNIT,downloadVerified=True)).encode())
    except BaseException:
        if installer.active(installer.UNIT):installer.stop(installer.UNIT)
        installer.start(old['unit'],prior.parent,prior)
        raise
if __name__=='__main__':
    cfg=json.loads(Path(sys.argv[1]).read_bytes())
    publish(cfg,json.load(sys.stdin))
