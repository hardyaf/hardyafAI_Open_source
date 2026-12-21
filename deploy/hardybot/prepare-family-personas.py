#!/usr/bin/env python3
"""Seed the common workshop and member notes once, preserving every existing file."""
import argparse
import difflib
import hashlib
import re
import os
from pathlib import Path
import secrets
import stat

DIR = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW
SEARCH_DIR = os.O_PATH | os.O_DIRECTORY | os.O_NOFOLLOW
TEMPLATES = Path(__file__).resolve().parents[2] / "config"

def directory(path, create):
    path = Path(path).absolute()
    fd = os.open("/",SEARCH_DIR)
    try:
        for part in path.parts[1:]:
            if part in {".",".."}:
                raise ValueError("Use a direct absolute path")
            try:
                child = os.open(part,SEARCH_DIR,dir_fd=fd)
            except FileNotFoundError:
                if not create:
                    raise
                try: os.mkdir(part,0o750,dir_fd=fd)
                except FileExistsError: pass
                child = os.open(part,SEARCH_DIR,dir_fd=fd)
            os.close(fd)
            fd = child
        # Only the destination needs a readable handle for listing or fsync.
        return os.open(".",DIR,dir_fd=fd)
    finally:
        os.close(fd)

def create_once(folder,name,content):
    fd = directory(folder,True)
    temp = ".seed-"+secrets.token_hex(12)
    try:
        with os.fdopen(os.open(temp,os.O_WRONLY|os.O_CREAT|os.O_EXCL,0o640,dir_fd=fd),"wb") as out:
            out.write(content)
            out.flush()
            os.fsync(out.fileno())
        try:
            os.link(temp,name,src_dir_fd=fd,dst_dir_fd=fd)
            os.fsync(fd)
        except FileExistsError:
            if not stat.S_ISREG(os.stat(name,dir_fd=fd,follow_symlinks=False).st_mode):
                raise ValueError("Member note is not a regular file")
    finally:
        os.unlink(temp,dir_fd=fd)
        os.close(fd)

def legacy(path,filename):
    fd = directory(path,False)
    try:
        try:
            raw = os.open(filename,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK,dir_fd=fd)
        except FileNotFoundError:
            return None
        with os.fdopen(raw,"rb") as old:
            info = os.fstat(old.fileno())
            if not stat.S_ISREG(info.st_mode) or info.st_nlink!=1 or info.st_size>32768:
                raise ValueError("Legacy note is not a supported regular file")
            data = old.read(32769)
            if len(data)!=info.st_size: raise ValueError("Legacy note changed during import")
            data.decode("utf-8")
            return data
    finally:
        os.close(fd)

def skill_files(base):
    """Capture only regular files beneath directory descriptors."""
    files = {}
    def visit(fd, relative):
        for name in sorted(os.listdir(fd)):
            if name.startswith(".") or name == "__pycache__": continue
            target = relative / name
            info = os.stat(name,dir_fd=fd,follow_symlinks=False)
            if stat.S_ISDIR(info.st_mode):
                child = os.open(name,DIR,dir_fd=fd)
                try: visit(child,target)
                finally: os.close(child)
            elif stat.S_ISREG(info.st_mode) and info.st_nlink == 1:
                raw = os.open(name,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK,dir_fd=fd)
                with os.fdopen(raw,"rb") as handle:
                    current = os.fstat(handle.fileno())
                    if not stat.S_ISREG(current.st_mode) or current.st_ino != info.st_ino or current.st_size > 4*1024*1024:
                        raise ValueError("Skill source changed or is too large")
                    data = handle.read(current.st_size+1)
                    if len(data) != current.st_size: raise ValueError("Skill source changed")
                    files[target] = data
            else:
                raise ValueError("Unsupported skill entry: "+str(target))
    handle=directory(base,False)
    try: visit(handle,Path())
    finally: os.close(handle)
    return files

def import_skills(library, sources):
    for label,source in sources:
        if source.absolute()==library.absolute(): continue
        authored=skill_files(source)
        for guide in sorted(p for p in authored if len(p.parts)==2 and p.name=="SKILL.md"):
            skill=guide.parent
            destination=library/skill
            target=directory(destination,True)
            os.close(target)
            original=skill_files(destination)
            proposals=[]
            for relative,data in sorted(authored.items()):
                if relative.parts[0]!=skill.name: continue
                suffix=relative.relative_to(skill)
                if suffix not in original:
                    create_once(destination/suffix.parent,suffix.name,data)
                elif original.get(suffix)!=data:
                    previous=original.get(suffix,b"")
                    try:
                        change=difflib.unified_diff(previous.decode().splitlines(True),data.decode().splitlines(True),
                            fromfile="shared/"+str(suffix),tofile=label+"/"+str(suffix))
                        proposals.append("".join(change))
                    except UnicodeDecodeError:
                        proposals.append("Binary variation "+str(suffix)+" at "+label+" sha256 "+hashlib.sha256(data).hexdigest()+"\n")
            if proposals:
                delta="".join(proposals).encode()
                key=hashlib.sha256(delta).hexdigest()[:12]
                create_once(destination/"references","variation-"+label+"-"+key+".patch",delta)

def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("family_root",type=Path,help="Workshop /opt/jarvis-data/family or its backing directory")
    parser.add_argument("--member",action="append",required=True,help="Enrolled member ID, optionally ID=/existing/native/workspace")
    parser.add_argument("--skill-library",type=Path)
    parser.add_argument("--skill-source",action="append",default=[],help="Origin label and directory as LABEL=/path")
    args=parser.parse_args()
    members={}
    for item in args.member:
        member,separator,source=item.partition("=")
        if not re.fullmatch("[a-z][a-z0-9-]{0,63}",member) or member in members: parser.error("Invalid or duplicate enrolled member")
        members[member]=Path(source) if separator else None
    notes=[(args.family_root, name + ".md", (TEMPLATES / ("family-" + name + ".md")).read_bytes()) for name in ("CORE", "SHARING")]
    for member,source in members.items():
        folder=args.family_root/"members"/member
        for name,heading in [("SOUL.md","Voice and interaction preferences"),("USER.md","Preferences and relationships")]:
            content=legacy(source,name) if source else None
            body=content if content is not None else ("# "+heading+"\n").encode()
            if name=="SOUL.md" and b"[Member wiki](" not in body:
                page={"theo":"theodore", "belle":"annabelle"}.get(member,member)
                body=body.rstrip()+("\n\n[Member wiki](jarvis-notes/"+page+".md)\n").encode()
            notes.append((folder,name,body))
    sources=[]
    for item in args.skill_source:
        label,sep,source=item.partition("=")
        if not sep or not re.fullmatch("[a-z][a-z0-9-]{0,63}",label) or not args.skill_library: parser.error("Invalid skill source")
        sources.append((label,Path(source)))
    for folder,name,value in notes: create_once(folder,name,value)
    if args.skill_library: import_skills(args.skill_library,sources)
    print("Prepared family guidance and",len(members),"member spaces")

if __name__=="__main__":
    main()
