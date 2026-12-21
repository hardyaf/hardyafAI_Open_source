"""Jarvis's offline workshop client. Accept a JSON card operation or look up a tool."""
import argparse
import hashlib
import json
from pathlib import Path
import re
import socket
import subprocess
import sys

SOCKET="/reference/family-review/board.sock"
REMOTE="ext::python3 /reference/application/tools/family-source-review.py transport /reference/family-review/receive.sock %S"


def request(data):
    with socket.socket(socket.AF_UNIX) as client:
        client.settimeout(30)
        client.connect(SOCKET)
        client.sendall(json.dumps(data).encode()+b"\n")
        with client.makefile("rb") as stream:
            result=json.loads(stream.readline())
    if result["status"]!=200:
        raise SystemExit(result["error"])
    return result["result"]


def main():
    parser=argparse.ArgumentParser()
    parser.add_argument("command",choices=("board","tool","skill","versions","refs"))
    parser.add_argument("name",nargs="?")
    parser.add_argument("--worktree",default="/opt/jarvis-data/source-work")
    args=parser.parse_args()
    git=["git","-c","protocol.ext.allow=always","-C",args.worktree]
    if args.command=="refs":
        subprocess.run(git+["ls-remote",REMOTE,"refs/heads/base","refs/heads/releases/*"],check=True)
        return
    if args.command=="board":
        print(json.dumps(request(json.load(sys.stdin) if not sys.stdin.isatty() else {"op":"list"}),indent=2))
        return
    if args.command=="skill":
        if not re.fullmatch(r"[a-zA-Z0-9_-]+",args.name or ""):
            parser.error("Supply an installed skill name")
        for root in map(Path,("/workspace/agent-skills","/workspace/skills")):
            path=(root/args.name/"SKILL.md").resolve()
            if path.is_relative_to(root) and path.is_file():
                print(json.dumps({"path":str(path),"sha256":hashlib.sha256(path.read_bytes()).hexdigest()}))
                return
        raise SystemExit("Skill unavailable")
    results=request({"op":"versions","fresh":True,"tool":args.name})
    print(json.dumps(results,indent=2),flush=True)
    if args.command=="tool":
        if not re.fullmatch(r"[a-zA-Z0-9_.-]+",args.name or ""):
            parser.error("Supply a tool name")
        for c in results["components"]:
            if c["component"]=="household" and c["state"]=="verified":
                subprocess.run(git+["fetch","--no-tags",REMOTE,"refs/tags/household/*:refs/tags/household/*"],check=True)
                for term in dict.fromkeys([args.name,(results.get("tool") or {}).get("declaredName",args.name)]):
                    subprocess.run(git+["grep","-n","-F","-e",term,c["source"],"--","services/household-control/src","plugins"])
                return
        raise SystemExit("Verified tool source unavailable")


if __name__=="__main__":
    main()
