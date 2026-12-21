#!/usr/bin/env python3
"""Provision household-owned data and the local proposal receiver after source installation."""
import json
import os
from pathlib import Path
import pwd
import subprocess

SOURCE=Path("/opt/hardy-home-credentials/source")
CONF=Path("/etc/hardy-home-credentials")
OWNER=pwd.getpwnam("codex")

def run(*args):
    return subprocess.run(["/usr/sbin/runuser","-u",OWNER.pw_name,"--","/usr/bin/env","-i",
        "HOME="+OWNER.pw_dir,"PATH=/usr/bin:/bin","XDG_RUNTIME_DIR=/run/user/"+str(OWNER.pw_uid),
        "DBUS_SESSION_BUS_ADDRESS=unix:path=/run/user/"+str(OWNER.pw_uid)+"/bus",*map(str,args)],check=True)

def owned_folder(folder):
    # Pin every directory. The model can change the backing guest directories.
    flags=os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW
    fd=os.open("/",flags)
    try:
        for name in folder.parent.parts[1:]:
            child=os.open(name,flags,dir_fd=fd)
            os.close(fd)
            fd=child
        try:
            os.mkdir(folder.name,0o750,dir_fd=fd)
            created=True
        except FileExistsError:
            created=False
        child=os.open(folder.name,flags,dir_fd=fd)
        try:
            if created: os.fchown(child,OWNER.pw_uid,OWNER.pw_gid)
            if os.fstat(child).st_uid!=OWNER.pw_uid:
                raise RuntimeError("Existing data directory has a different owner: "+str(folder))
        finally: os.close(child)
    finally: os.close(fd)

def main():
    if os.geteuid()!=0: raise SystemExit("Run through the reviewed service promotion")
    cfg=json.loads((CONF/"domains.json").read_text())
    native=json.loads((CONF/"openclaw.json").read_text())
    workshop=cfg["execution"]["workshop"]
    data=Path(workshop["dataRoot"])
    family=data/"system/opt/jarvis-data/family"
    reference=data/"reference"
    socket_dir=reference/"family-review"
    owned_folder(family)
    owned_folder(socket_dir)
    library=Path(workshop["skillsRoot"])
    args=[SOURCE/"deploy/hardybot/prepare-family-personas.py",family,"--skill-library",library,
          "--skill-source","installed="+cfg["execution"]["skillsRoot"]]
    for member,agent in [("alex","main"),("natasha","natasha"),("theo","theo"),("belle","belle")]:
        workspace=Path(native["agents"]["entries"][agent]["workspace"])
        args+=["--member",member+"="+str(workspace) if workspace.is_dir() else member]
        if workspace.joinpath("skills").is_dir() and workspace/"skills"!=library:
            args+=["--skill-source",member+"="+str(workspace/"skills")]
    run("/usr/bin/python3","-I",*args)
    store=Path(OWNER.pw_dir)/".local/share/hardy-home/family-review"
    run("/usr/bin/mkdir","-p","-m","0700",store)
    repo=store/"proposals.git"
    tool=SOURCE/"tools/family-source-review.py"
    if not repo.exists(): run("/usr/bin/python3","-I",tool,"init",repo,reference/"application")
    run("/usr/bin/git","--git-dir",repo,"rev-parse","--verify","refs/heads/base")
    cfgdir=Path(OWNER.pw_dir)/".config/hardy-home"
    unitdir=Path(OWNER.pw_dir)/".config/systemd/user"
    # Install user-owned service files as the operator, never through root writes to home.
    run("/usr/bin/mkdir","-p",cfgdir,unitdir)
    content=f"REVIEW_TOOL={tool}\nREVIEW_REPOSITORY={repo}\nREVIEW_SOCKET={socket_dir}/receive.sock\n"
    run("/usr/bin/python3","-I","-c",
        "from pathlib import Path; import os,sys,tempfile; p=Path(sys.argv[1]); fd,t=tempfile.mkstemp(dir=p.parent); "
        "f=os.fdopen(fd,'w'); f.write(sys.argv[2]); f.close(); os.replace(t,p)",
        cfgdir/"family-review.env",content)
    run("/usr/bin/install","-m","0644",SOURCE/"deploy/hardybot/hardy-family-review.service",unitdir/"hardy-family-review.service")
    run("/usr/bin/systemctl","--user","daemon-reload")
    run("/usr/bin/systemctl","--user","enable","--now","hardy-family-review.service")
    run("/usr/bin/systemctl","--user","is-active","hardy-family-review.service")

if __name__=="__main__":
    main()
