"""Prepare and apply a content-addressed change to the existing Hardy Home web client."""
import hashlib
import json
import os
from pathlib import Path
import re
import stat
from install_file import write
from releases import atomic,digest,run,revision,regular_bytes

# The approval page, device identity, API transport, build scripts and backend have separate owner-installed adapters.
MODULES=frozenset("index.html app.mjs styles.css planes.mjs sidebar.mjs markdown.mjs chat.mjs fitbit.mjs dictation.mjs library.mjs media.mjs receipts.mjs workspace.mjs notifications.mjs diagnostics.mjs".split())
PREFIX="apps/hardy-home-web/"
APP_PREFIX="services/household-control/src/"
APP_FILES=frozenset(("household-planes.ts","conversation-organization.ts","conversation-organization-routes.ts",
                     "client-views/routes.ts","client-views/static.ts"))


def normalized(data):
    return data.replace(b'\r\n',b'\n')


def prepare(repo,branch,plans):
    if not re.fullmatch(r'review/[A-Za-z0-9_-]+',branch):raise ValueError("Invalid proposal")
    base=revision(repo,"refs/heads/base");head=revision(repo,"refs/heads/"+branch)
    if not head:raise ValueError("Missing review branch")
    run(repo,"merge-base","--is-ancestor",base,head)
    changed=run(repo,"diff","--name-only","-z",base,head).decode().split('\0')[:-1]
    if not changed:raise ValueError("Empty proposal")
    entries={}
    target="household-interface" if all(name.startswith(APP_PREFIX) for name in changed) else "web"
    for name in changed:
        if target=="household-interface":
            filename=name.removeprefix(APP_PREFIX)
            if filename not in APP_FILES:raise ValueError("This server change needs a sealed platform release")
            new=normalized(run(repo,"show",head+":"+name))
            prior=normalized(run(repo,"show",base+":"+name))
            if not new or len(new)>1024*1024:raise ValueError("Invalid application source size")
            entries[filename]={"before":digest(prior),"after":digest(new)}
            atomic(Path(plans)/(digest(new)+'.blob'),new)
            continue
        parts=Path(name).parts
        if len(parts)!=4 or parts[:2]!=("apps","hardy-home-web") or parts[2] not in ("src","dist") or parts[3] not in MODULES:
            raise ValueError("This release target requires a separately sealed adapter")
        filename=parts[3]
        new=run(repo,"show",head+":"+PREFIX+"src/"+filename)
        if len(new)>1024*1024:raise ValueError("Web asset too large")
        prior=run(repo,"show",base+":"+PREFIX+"src/"+filename)
        if normalized(run(repo,"show",base+":"+PREFIX+"dist/"+filename))!=normalized(prior):
            raise ValueError("Existing served asset differs from its source")
        if PREFIX+"dist/"+filename in changed and normalized(run(repo,"show",head+":"+PREFIX+"dist/"+filename))!=normalized(new):
            raise ValueError("Source and built asset differ")
        if normalized(new)==normalized(prior):raise ValueError("Empty web asset change")
        entries[filename]={"before":digest(normalized(prior)),"after":digest(normalized(new))}
        atomic(Path(plans)/(entries[filename]['after']+'.blob'),normalized(new))
    data=json.dumps({"target":target,"kind":"application-files-v1","base":base,"revision":head,"files":entries},sort_keys=True).encode()
    key=digest(data)
    atomic(Path(plans)/(key+'.json'),data)
    return {"target":target,"digest":key,"revision":head}


def install(plan,blobs,roots,index_path,journal,verify_only=False):
    target=plan.get("target")
    allowed=MODULES if target=="web" else APP_FILES if target=="household-interface" else frozenset()
    if plan.get("kind")!="application-files-v1" or not plan["files"] or set(plan["files"])-allowed:
        raise ValueError("Unsupported web plan")
    index_path=Path(index_path);index=json.loads(index_path.read_bytes())
    changes=[]
    for filename,entry in plan["files"].items():
        if any(not re.fullmatch('[0-9a-f]{64}',entry[k]) for k in ('before','after')):
            raise ValueError("Invalid content identity")
        payload=regular_bytes(Path(blobs)/(entry['after']+'.blob'),1024*1024)
        if len(payload)>1024*1024 or digest(payload)!=entry['after']:raise ValueError("Sealed blob differs")
        for i,root in enumerate(roots):
            paths=[PREFIX+sub+"/"+filename for sub in ("src","dist")] if target=="web" else [APP_PREFIX+filename]
            for name in paths:
                path=Path(root)/name
                if path.resolve()!=path or not path.is_file() or path.stat().st_nlink!=1:raise ValueError("Unexpected installed file")
                current=path.read_bytes();actual=digest(normalized(current))
                if actual not in (entry["before"],entry["after"]) or (verify_only and actual!=entry["after"]):
                    raise ValueError("Installed web asset differs")
                successor=payload.replace(b'\n',b'\r\n') if b'\r\n' in current and b'\n' not in current.replace(b'\r\n',b'') else payload
                if i==len(roots)-1:
                    key="application/"+name
                    if index.get(key)!=digest(current) and not (actual==entry['after'] and not verify_only):
                        raise ValueError("Reference index differs")
                    index[key]=digest(successor)
                if actual!=entry["after"]:changes.append((path,current,successor))
    if verify_only:return
    # Keep original bytes and metadata before each atomic write. On interruption, replay the exact plan.
    def replace(path,before,after):
        owner=next((Path(root).stat() for root in roots if path.is_relative_to(root)),index_path.parent.stat())
        write(path,before,after,owner.st_uid,owner.st_gid)
    encoded=(json.dumps(index,indent=2)+'\n').encode()
    if json.loads(index_path.read_bytes())!=index:changes.append((index_path,index_path.read_bytes(),encoded))
    journal=Path(journal);journal.mkdir(exist_ok=True,parents=True)
    written=[]
    try:
        for path,old,new in changes:
            key=digest(str(path).encode());backup=journal/key
            if not backup.exists():atomic(backup,old)
            if path.read_bytes()!=old:raise ValueError("Concurrent release changed preimage")
            replace(path,old,new);written.append((path,new,old))
    except Exception:
        for path,successor,old in reversed(written):replace(path,successor,old)
        raise
