"""Run only installed, operator-sealed release adapters after exact board approval."""
import hashlib
import json
import os
from pathlib import Path
import re
import sqlite3
import stat
import subprocess
import time

from server import sealed

class ActiveWork(Exception):
    pass


def protected(path, kind):
    path=Path(path)
    if not path.is_absolute() or path.resolve()!=path:
        raise ValueError("Invalid protected release path")
    for part in (path,*path.parents):
        s=part.stat()
        if s.st_uid!=0 or s.st_mode&0o022:
            raise ValueError("Release adapter must be installed by owner")
    if not kind(path.stat().st_mode):
        raise ValueError("Unexpected release object type")
    return path


def run_next(db,registry,run=subprocess.run,*,web=None):
    # An interrupted adapter must support repeated verify/apply for its sealed plan.
    # The systemd oneshot/lock serializes workers. The row survives process replacement.
    with db:
        db.execute("BEGIN IMMEDIATE")
        row=db.execute("SELECT * FROM releases WHERE status IN ('approved','running') ORDER BY rowid LIMIT 1").fetchone()
        if row is None:
            return False
        db.execute("UPDATE releases SET status='running' WHERE card=? AND version=?",(row["card"],row["version"]))
    state="failed"
    try:
        if row["target"] in ("web","household-interface","android") and web:
            receipt=web(row)
        else:
            path=protected(Path(registry)/(row["digest"]+".json"),stat.S_ISREG)
            plan=sealed(path.parent,row["digest"],row["revision"],row["target"])
            entry=protected(plan["adapter"],stat.S_ISREG)
            if hashlib.sha256(entry.read_bytes()).hexdigest()!=plan["adapterSha256"]:
                raise ValueError("Installed adapter changed")
            argv=[str(entry),str(path)]
            opts=dict(env={"PATH":"/usr/sbin:/usr/bin:/sbin:/bin","LANG":"C.UTF-8"},cwd="/",
                      stdin=subprocess.DEVNULL,stderr=subprocess.DEVNULL,timeout=900,check=True)
            run(argv+["apply"],stdout=subprocess.DEVNULL,**opts)
            receipt=json.loads(run(argv+["verify"],stdout=subprocess.PIPE,**opts).stdout)
        if (receipt.get("revision"),receipt.get("target"),receipt.get("verified"),receipt.get("visibility")) != (
                row["revision"],row["target"],True,"verified"):
            raise ValueError("Independent verification pending")
        state="verified"
        summary="Verified "+row["revision"]+" on "+row["target"]
    except ActiveWork:
        with db:
            db.execute("UPDATE releases SET status='approved' WHERE card=? AND version=?",(row["card"],row["version"]))
        return False
    except (OSError,ValueError,subprocess.SubprocessError,KeyError) as exc:
        summary="Release verification requires attention ("+type(exc).__name__+")"
    with db:
        db.execute("UPDATE releases SET status=?,receipt=? WHERE card=? AND version=?",
                   (state,summary,row["card"],row["version"]))
        db.execute("UPDATE cards SET state=?,version=version+1 WHERE id=?",
                   ("Implemented" if state=="verified" else "In progress",row["card"]))
        db.execute("INSERT INTO events(card,actor,action,body,at) VALUES(?,'Release service','verify',?,?)",
                   (row["card"],summary,int(time.time())))
    return True


if __name__=="__main__":
    import argparse,fcntl
    from board import connect
    p=argparse.ArgumentParser()
    p.add_argument("config")
    args=p.parse_args()
    lock=os.open("/run/hardy-ticket-release.lock",os.O_CREAT|os.O_NOFOLLOW|os.O_WRONLY,0o600)
    fcntl.flock(lock,fcntl.LOCK_EX)
    cfg=json.loads(protected(args.config,stat.S_ISREG).read_bytes())
    from web_release import install
    from urllib.request import urlopen
    from releases import digest
    from inventory import tls
    def deploy_web(row):
        from releases import atomic
        target=row["target"]
        plan=sealed(cfg["prepared"],row["digest"],row["revision"],target)
        if target=="android":
            subprocess.run(["runuser","-u","codex","--","/usr/bin/python3","-EsB",str(Path(__file__).with_name("android_release.py")),cfg["publisherConfig"]],input=json.dumps(plan).encode(),check=True,timeout=300)
            subprocess.run(["systemctl","start","hardy-review-publish.service"],check=True,timeout=180)
            observed=json.loads((Path(cfg["observations"])/"android.json").read_bytes())
            if observed["record"]["artifact"]!=plan["artifact"]:raise ValueError("Android visibility pending")
            return dict(target=target,revision=row["revision"],verified=True,visibility="verified")
        journal=Path(cfg["backups"])/row["digest"]
        journal.mkdir(parents=True,exist_ok=True)
        prefix="apps/hardy-home-web/dist/" if target=="web" else "services/household-control/src/"
        if target!="web":
            with sqlite3.connect("file:"+cfg["controlDatabase"]+"?mode=ro",uri=True) as control:
                if control.execute("SELECT count(*) FROM submissions WHERE status IN ('queued','dispatching','running') OR recovery_required=1").fetchone()[0]:raise ActiveWork()
        reverse=dict(plan,files={})
        for name,entry in plan["files"].items():
            original=journal/(entry["before"]+'.blob')
            if not original.exists():
                old=(Path(cfg["roots"][1])/(prefix+name)).read_bytes().replace(b'\r\n',b'\n')
                if digest(old)!=entry["before"]:raise ValueError("Rollback preimage unavailable")
                atomic(original,old)
            reverse["files"][name]={"before":entry["after"],"after":entry["before"]}
        def restart():
            import pwd
            if target!="web":
                uid=pwd.getpwnam("codex").pw_uid
                subprocess.run(["runuser","-u","codex","--","env","XDG_RUNTIME_DIR=/run/user/"+str(uid),"systemctl","--user","restart","household-control.service"],check=True,timeout=160)
                subprocess.run(["systemctl","restart","hardy-home-credentials.service"],check=True,timeout=120)
        args=(cfg["roots"],cfg["index"])
        install(plan,cfg["prepared"],*args,journal)
        try:
            restart()
            install(plan,cfg["prepared"],*args,journal,verify_only=True)
            if target=="web":
                for name,entry in plan["files"].items():
                    with urlopen(cfg["servedWeb"]+name,context=tls(cfg),timeout=10) as response:
                        if digest(response.read().replace(b'\r\n',b'\n'))!=entry["after"]:raise ValueError("Served asset differs")
            subprocess.run(["systemctl","start","hardy-review-publish.service"],check=True,timeout=180)
            component="web" if target=="web" else "household"
            visibility=json.loads((Path(cfg["observations"])/(component+".json")).read_bytes())
            for name in plan["files"]:
                key=prefix+name
                if visibility["files"][key]!=digest((Path(cfg["roots"][1])/key).read_bytes()):raise ValueError("Source visibility pending")
        except Exception:
            install(reverse,journal,*args,journal/'rollback')
            restart()
            subprocess.run(["systemctl","start","hardy-review-publish.service"],check=True,timeout=180)
            raise
        return dict(target=target,revision=row["revision"],verified=True,visibility="verified")
    with connect(cfg["database"]) as db:
        db.execute("PRAGMA trusted_schema=OFF")
        run_next(db,cfg["plans"],web=deploy_web)
