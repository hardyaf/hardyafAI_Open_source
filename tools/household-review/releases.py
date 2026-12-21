"""Publish verified component source through the existing local Git receiver."""
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import stat
import tempfile
import time


def digest(data):
    return hashlib.sha256(data).hexdigest()


def regular_bytes(path, maximum):
    fd=os.open(path,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK)
    with os.fdopen(fd,'rb') as stream:
        s=os.fstat(fd)
        if not stat.S_ISREG(s.st_mode) or s.st_size>maximum:raise ValueError("Unexpected release input")
        result=stream.read(maximum+1)
        if len(result)!=s.st_size:raise ValueError("Release input changed")
        return result


def atomic(path, data):
    path = Path(path)
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as out:
        temp = Path(out.name)
        try:
            out.write(data)
            out.flush()
            os.fsync(out.fileno())
            os.fchmod(out.fileno(), 0o644)
        except BaseException:
            temp.unlink()
            raise
    try:
        os.replace(temp,path)
    finally:
        temp.unlink(missing_ok=True)


def run(repo, *args, body=None, env=None):
    return subprocess.check_output(["git","-c","safe.directory="+str(repo), "--git-dir", str(repo), *args],input=body,env=env)


def revision(repo, ref):
    p=subprocess.run(["git","-c","safe.directory="+str(repo),"--git-dir",str(repo),"rev-parse","--verify","--quiet",ref],capture_output=True)
    return p.stdout.decode().strip() if p.returncode == 0 else None


def observed(root, files):
    root=Path(root).resolve(strict=True)
    contents={}
    for name,expected in sorted(files.items()):
        path=root/name
        if not path.is_relative_to(root) or path.resolve(strict=True)!=path or not path.is_file():
            raise ValueError("Invalid source path: "+name)
        data=path.read_bytes()
        if digest(data)!=expected:
            raise ValueError("Source changed: "+name)
        contents[name]=data
    return contents


def publish(repo, record, root, files):
    """Overlay one verified component; refs and composed review base advance in one CAS."""
    component=record["component"]
    if not re.fullmatch(r"[a-z0-9-]+",component) or not files:
        raise ValueError("Missing component or source")
    content=observed(root,files)
    key=digest(json.dumps([record,files],sort_keys=True).encode())
    live="refs/heads/releases/"+component
    immutable="refs/tags/household/"+component+"/"+key
    base="refs/heads/base"
    before=revision(repo,base)
    old=revision(repo,live)
    if not before:
        raise ValueError("Review base missing")
    identity={"GIT_AUTHOR_NAME":"Hardy Home","GIT_COMMITTER_NAME":"Hardy Home",
              "GIT_AUTHOR_EMAIL":"releases@localhost","GIT_COMMITTER_EMAIL":"releases@localhost"}
    with tempfile.TemporaryDirectory() as tmp:
        env=dict(os.environ,**identity,GIT_INDEX_FILE=tmp+"/index")
        def indexed(*args,body=None):
            return run(repo,*args,body=body,env=env).decode().strip()
        def put(path,body):
            blob=indexed("hash-object","-w","--stdin",body=body)
            row=indexed("ls-files","-s","--",path)
            mode=row.split()[0] if row else "100644"
            if mode not in ("100644","100755"):
                raise ValueError("Unsupported Git entry "+path)
            indexed("update-index","--add","--cacheinfo",mode,blob,path)
        indexed("read-tree",before)
        metadata=".household/releases/"+component+".json"
        previous=subprocess.run(["git","-c","safe.directory="+str(repo),"--git-dir",str(repo),"show",before+":"+metadata],capture_output=True)
        if previous.returncode==0:
            for path in set(json.loads(previous.stdout)["files"])-set(files):
                indexed("update-index","--force-remove","--",path)
        for path,body in content.items():
            put(path,body)
        put(metadata,json.dumps(dict(record,files=files),sort_keys=True).encode()+b"\n")
        tree=indexed("write-tree")
        if tree==indexed("rev-parse",before+"^{tree}") and old:
            return old
        head=indexed("commit-tree",tree,"-p",before,"-m","Publish "+component+" "+key[:12])
        pinned=revision(repo,immutable) or head
        txn=["start","update "+base+" "+head+" "+before,"update "+live+" "+pinned+" "+(old or "0"*40)]
        if not revision(repo,immutable):
            txn.append("create "+immutable+" "+pinned)
        indexed("update-ref","--stdin",body=("\n".join(txn+["prepare","commit",""])).encode())
        return pinned


def inspect(repo, record, installed, files):
    """Fresh observation is independent of the newest proposal or release branch."""
    metadata=".household/releases/"+record["component"]+".json"
    result=dict(record,observedAt=int(time.time()))
    try:
        observed(installed, files)
    except (OSError,ValueError) as e:
        return dict(result,state="observation unavailable",detail=str(e))
    immutable="refs/tags/household/"+record["component"]+"/"+digest(json.dumps([record,files],sort_keys=True).encode())
    ref=revision(repo,immutable)
    if ref:
        published=json.loads(run(repo,"show",ref+":"+metadata))
        if published==dict(record,files=files):
            return dict(result,state="verified",source=ref,archive=record.get("artifact"))
    return dict(result,state="source visibility pending")
