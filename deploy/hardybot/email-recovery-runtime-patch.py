"""Pinned native recovery overlay; the protected promotion owns every write."""
from pathlib import Path,PurePosixPath
import hashlib,json
def sha(body):return hashlib.sha256(body).hexdigest()
def rows(source):
    value=json.loads((Path(source)/'deploy/hardybot/patches/email-recovery-runtime.json').read_text())
    if value['nativeVersion']!='2026.9.8' or len(value['files'])!=1:raise RuntimeError('email_recovery_manifest_invalid')
    for row in value['files']:
        path=PurePosixPath(row['path'])
        if path.is_absolute() or '..' in path.parts or path.parts[0]!='dist' or path.suffix!='.mjs':raise RuntimeError('email_recovery_path_invalid')
    return value['files']
def payloads(runtime,source):
    runtime=Path(runtime)
    if json.loads((runtime/'package.json').read_text())['version']!='2026.9.8':raise RuntimeError('email_recovery_native_version_changed')
    result={}
    for row in rows(source):
        path=runtime/row['path']
        if path.is_symlink():raise RuntimeError('email_recovery_native_symlink')
        body=path.read_bytes();digest=sha(body)
        if digest==row['afterSha256']:result[row['path']]=body;continue
        if digest!=row['beforeSha256']:raise RuntimeError('email_recovery_preimage_changed')
        text=body.decode('utf8')
        for before,after in row['edits']:
            if text.count(before)!=1:raise RuntimeError('email_recovery_anchor_changed')
            text=text.replace(before,after)
        body=text.encode('utf8')
        if sha(body)!=row['afterSha256']:raise RuntimeError('email_recovery_payload_changed')
        result[row['path']]=body
    return result
def installed(runtime,source):
    try:return all(sha((Path(runtime)/row['path']).read_bytes())==row['afterSha256'] for row in rows(source))
    except (OSError,ValueError,KeyError,RuntimeError):return False
