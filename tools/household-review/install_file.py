"""Replace a sealed regular application file under its installation owner."""
import contextlib
import hashlib
import os
from pathlib import Path
import secrets
import stat


@contextlib.contextmanager
def parent_fd(path):
    path=Path(path)
    if not path.is_absolute() or '..' in path.parts:raise ValueError("Absolute installation path required")
    flags=os.O_PATH|os.O_NOFOLLOW|os.O_DIRECTORY
    fd=os.open('/',flags)
    try:
        for part in path.parent.parts[1:]:
            nxt=os.open(part,flags,dir_fd=fd)
            os.close(fd);fd=nxt
        yield fd
    finally:os.close(fd)


def write(path, old, new, uid, gid):
    path=Path(path)
    def deliver():
        with parent_fd(path) as parent:
            directory=os.fstat(parent)
            if directory.st_uid!=uid or (uid==0 and directory.st_mode&0o022):
                raise ValueError("Installation directory owner differs: "+str(path.parent))
            mode=0o644;attrs={}
            if old is not None:
                fd=os.open(path.name,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK,dir_fd=parent)
                with os.fdopen(fd,'rb') as src:
                    s=os.fstat(fd)
                    if not stat.S_ISREG(s.st_mode) or s.st_uid!=uid or s.st_nlink!=1 or s.st_mode&0o7000 or src.read(len(old)+1)!=old:
                        raise ValueError("Installation preimage differs: "+str(path))
                    mode=stat.S_IMODE(s.st_mode);out_gid=s.st_gid
                    attrs={k:os.getxattr(fd,k) for k in os.listxattr(fd)}
                    if 'security.capability' in attrs:raise ValueError("Capability-bearing file outside application scope")
            else:
                try:os.stat(path.name,dir_fd=parent,follow_symlinks=False)
                except FileNotFoundError:pass
                else:raise ValueError("Installation path already exists")
                out_gid=gid
            if new is None:
                os.unlink(path.name,dir_fd=parent)
                return
            temp='.review-'+secrets.token_hex(12)
            fd=os.open(temp,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600,dir_fd=parent)
            try:
                with os.fdopen(fd,'wb') as dst:
                    dst.write(new);dst.flush()
                    os.fchown(fd,uid,out_gid);os.fchmod(fd,mode)
                    for key,value in attrs.items():os.setxattr(fd,key,value)
                    os.fsync(fd)
                os.replace(temp,path.name,src_dir_fd=parent,dst_dir_fd=parent)
            finally:
                try:os.unlink(temp,dir_fd=parent)
                except FileNotFoundError:pass
    if os.geteuid()==uid:deliver();return
    if os.geteuid()!=0:raise PermissionError("Installation owner required")
    pid=os.fork()
    if pid==0:
        try:
            os.setgroups([]);os.setgid(gid);os.setuid(uid);deliver()
        except BaseException as e:
            os.write(2,(str(e)+'\n').encode());os._exit(1)
        os._exit(0)
    if os.waitpid(pid,0)[1]!=0:raise ValueError("Owner-scoped update failed: "+str(path))
