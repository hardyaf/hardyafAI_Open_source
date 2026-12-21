"""Unix-only board service, using separate ingress and workshop sockets."""
import argparse
from contextlib import closing
import json
import os
from pathlib import Path
import pwd
import socket
import socketserver
import sqlite3
import struct
import subprocess
import threading
import time

from board import action, connect
from releases import digest, inspect, regular_bytes
from web_release import prepare


def sealed(directory, plan, revision, target):
    if len(plan)!=64 or any(c not in "0123456789abcdef" for c in plan):
        raise ValueError("Invalid release digest")
    raw=regular_bytes(Path(directory)/(plan+".json"),65536)
    data=json.loads(raw)
    if digest(raw)!=plan or data["revision"]!=revision or data["target"]!=target:
        raise ValueError("Sealed release differs")
    return data


class Handler(socketserver.StreamRequestHandler):
    def handle(self):
        self.request.settimeout(15)
        cfg=self.server.settings
        try:
            data=json.loads(self.rfile.readline(65537))
            if not isinstance(data,dict):
                raise ValueError("Expected object")
            actor="Jarvis"
            if self.server.ingress:
                _,uid,_=struct.unpack("3i",self.request.getsockopt(socket.SOL_SOCKET,socket.SO_PEERCRED,12))
                if uid!=cfg["ingressUid"]:
                    raise PermissionError("Invalid ingress identity")
                actor=data.pop("actor")
                if actor not in ("Alex","Viewer"):
                    raise PermissionError("Unknown actor")
            else:
                data.pop("actor",None)
            if data.get("op")=="versions":
                if data.get("fresh",False) and actor=="Jarvis" and cfg.get("refresh"):
                    start=time.time()
                    Path(cfg["refresh"]).touch()
                    status=Path(cfg["observations"])/"status.info"
                    for _ in range(100):
                        if status.exists() and status.stat().st_mtime>=start:break
                        time.sleep(.1)
                observed=[]
                for f in sorted(Path(cfg["observations"]).glob("*.json")):
                    v=json.loads(f.read_bytes())
                    item=inspect(cfg["repo"],v["record"],v["root"],v["files"])
                    stamp=f.with_suffix(".status")
                    if stamp.exists():
                        info=json.loads(stamp.read_bytes())
                        item["lastReleaseCheck"]=info.get("checkedAt")
                        if info.get("state")!="verified":item.update(info)
                    observed.append(item)
                folder=Path(cfg["observations"])
                state=folder/"status.info"
                last=json.loads(state.read_bytes()) if state.exists() else {"state":"source visibility pending"}
                runtime=folder/"runtime.info"
                if runtime.exists():
                    info=json.loads(runtime.read_bytes())
                    observed.extend(dict(item,observedAt=info["checkedAt"]) for item in info["components"])
                if time.time()-last.get("checkedAt",0)>180:
                    last["state"]="source visibility pending"
                if last["state"]!="verified":
                    for item in observed:
                        record=folder/(item["component"]+".status")
                        state=json.loads(record.read_bytes()) if record.exists() else {}
                        if state.get("state")!="verified" or time.time()-state.get("checkedAt",0)>180:
                            item.update(state)
                            item["state"]="source visibility pending"
                result={"components":observed,"reconciliation":last}
                if isinstance(data.get("tool"),str) and (folder/"tools.info").is_file():
                    result["tool"]=json.loads((folder/"tools.info").read_bytes()).get(data["tool"])
            elif data.get("op")=="prepare":
                if actor not in ("Jarvis","Alex"):
                    raise PermissionError("Proposal identity required")
                if data.get("target")=="android":
                    from android_release import prepare as prepare_android
                    result=prepare_android(cfg["repo"],data.get("branch",""),data.get("artifact",""),cfg["observations"],cfg["prepared"])
                else:result=prepare(cfg["repo"],data.get("branch",""),cfg["prepared"])
            else:
                with closing(connect(cfg["database"])) as db:
                    result=action(db,cfg["repo"],actor,data,lambda p,r,t:sealed(cfg["prepared"] if t in ("web","household-interface","android") else cfg["plans"],p,r,t))
            reply={"status":200,"result":result}
        except PermissionError as e:
            reply={"status":403,"error":str(e)}
        except (ValueError,KeyError,FileNotFoundError,subprocess.SubprocessError,sqlite3.IntegrityError) as e:
            reply={"status":409,"error":str(e) if isinstance(e,ValueError) else "Ticket or sealed proposal unavailable"}
        except Exception:
            reply={"status":503,"error":"Board unavailable"}
        self.wfile.write((json.dumps(reply)+"\n").encode())


class Listener(socketserver.ThreadingUnixStreamServer):
    daemon_threads=True


def serve(cfg):
    listeners=[]
    try:
        inherited=int(os.environ.get("LISTEN_PID",0))==os.getpid() and int(os.environ.get("LISTEN_FDS",0))==2
        names=os.environ.get("LISTEN_FDNAMES","").split(":")
        for ingress,key in [(True,"ingressSocket"),(False,"workshopSocket")]:
            path=Path(cfg[key])
            if inherited:
                server=Listener(str(path),Handler,bind_and_activate=False)
                server.socket.close()
                server.socket=socket.socket(fileno=3+names.index(key))
                server.settings=cfg
                server.ingress=ingress
                listeners.append(server)
                continue
            if path.is_socket():
                with socket.socket(socket.AF_UNIX) as probe:
                    if probe.connect_ex(str(path))==0:
                        raise RuntimeError("Listener already active")
                path.unlink()
            server=Listener(str(path),Handler)
            listeners.append(server)
            server.settings=cfg
            server.ingress=ingress
            path.chmod(0o660)
        for server in listeners[1:]:
            threading.Thread(target=server.serve_forever,daemon=True).start()
        listeners[0].serve_forever()
    finally:
        for server in listeners:
            server.server_close()
            if not inherited:Path(server.server_address).unlink(missing_ok=True)


if __name__=="__main__":
    parser=argparse.ArgumentParser()
    parser.add_argument("config")
    cfg=json.loads(Path(parser.parse_args().config).read_bytes())
    cfg["ingressUid"]=pwd.getpwnam(cfg["ingressUser"]).pw_uid
    serve(cfg)
