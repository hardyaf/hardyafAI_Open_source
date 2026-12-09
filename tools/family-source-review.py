#!/usr/bin/env python3
"""Submit and retrieve Jarvis proposals through the workshop's local Unix socket."""
import argparse
import os
from pathlib import Path
import socket
import socketserver
import stat
import subprocess
import sys
import tempfile
import threading

GIT = "/usr/bin/git"
ENV = {"HOME": "/nonexistent", "PATH": "/usr/bin:/bin", "GIT_CONFIG_NOSYSTEM": "1",
       "GIT_CONFIG_GLOBAL": "/dev/null", "LANG": "C", "GIT_TERMINAL_PROMPT": "0"}
HOOK = """#!/bin/sh
set -eu
while read -r old new ref; do
  case "$ref" in refs/heads/review/?*) ;; *) echo "Use refs/heads/review/<name>" >&2; exit 1 ;; esac
  case "$new" in *[!0]*) ;; *) echo "Proposal deletion is disabled" >&2; exit 1 ;; esac
  test "$(git cat-file -t "$new")" = commit
  git merge-base --is-ancestor refs/heads/base "$new" || { echo "Start from the published base" >&2; exit 1; }
done
"""

def git(repo, *args, **kwargs):
    return subprocess.run([GIT, "--git-dir", str(repo), *args], env=ENV, check=True, **kwargs)

def initialize(repo, source):
    # Source is the operator-maintained application reference already visible to Jarvis.
    source = source.resolve(strict=True)
    repo = repo.absolute()
    if repo.exists() or repo.is_relative_to(source) or (source / ".git").exists():
        raise ValueError("Use a new review repository and the clean application reference tree")
    with tempfile.TemporaryDirectory(dir=repo.parent) as tmp:
        fresh = Path(tmp) / "review.git"
        subprocess.run([GIT, "init", "--bare", "-b", "base", str(fresh)], env=ENV, check=True)
        git(fresh, "config", "receive.denyDeletes", "true")
        git(fresh, "config", "receive.denyNonFastForwards", "true")
        git(fresh, "config", "receive.fsckObjects", "true")
        git(fresh, "config", "receive.maxInputSize", "256m")
        hook = fresh / "hooks" / "pre-receive"
        hook.write_text(HOOK)
        hook.chmod(0o755)
        index = dict(ENV, GIT_INDEX_FILE=str(Path(tmp) / "index"))
        def snapshot(*args):
            return subprocess.check_output([GIT, "--git-dir", str(fresh), "--work-tree", str(source), *args],
                                           env=index, cwd=source, text=True).strip()
        snapshot("add", "-f", "--all", "--", ".")
        tree = snapshot("write-tree")
        commit = snapshot("-c", "user.name=Hardy Home", "-c", "user.email=jarvis@localhost",
                          "commit-tree", tree, "-m", "Household application review base")
        git(fresh, "update-ref", "refs/heads/base", commit)
        fresh.rename(repo)
        print(commit)

class ReviewConnection(socketserver.BaseRequestHandler):
    def handle(self):
        mode = self.request.recv(1)
        command = {b"R": "upload-pack", b"W": "receive-pack"}.get(mode)
        if command:
            subprocess.run([GIT, command, str(self.server.repo)], env=ENV, stdin=self.request,
                           stdout=self.request, check=False)

def serve(repo, address):
    repo = repo.resolve(strict=True)
    if (repo / "hooks" / "pre-receive").read_text() != HOOK:
        raise ValueError("Missing proposal ref policy")
    if address.exists() or address.is_symlink():
        if not stat.S_ISSOCK(address.lstat().st_mode):
            raise ValueError("Review socket path is occupied")
        with socket.socket(socket.AF_UNIX) as probe:
            try:
                probe.connect(str(address))
            except ConnectionRefusedError:
                address.unlink()
            else:
                raise ValueError("Review socket already active")
    with socketserver.UnixStreamServer(str(address), ReviewConnection) as server:
        server.repo = repo
        address.chmod(0o660)
        try:
            server.serve_forever()
        finally:
            address.unlink(missing_ok=True)

def transport(address, service):
    mode = {"git-upload-pack": b"R", "git-receive-pack": b"W"}[service]
    with socket.socket(socket.AF_UNIX) as conn:
        conn.connect(str(address))
        conn.sendall(mode)
        def send():
            try:
                while data := os.read(sys.stdin.fileno(), 65536):
                    conn.sendall(data)
            except (BrokenPipeError, ConnectionResetError):
                pass
            finally:
                try:
                    conn.shutdown(socket.SHUT_WR)
                except OSError:
                    pass
        threading.Thread(target=send, daemon=True).start()
        with conn.makefile("rb", buffering=0) as reader:
            while data := reader.read(65536):
                sys.stdout.buffer.write(data)
                sys.stdout.buffer.flush()

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    modes = parser.add_subparsers(dest="mode", required=True)
    init = modes.add_parser("init")
    init.add_argument("repository", type=Path)
    init.add_argument("application_reference", type=Path)
    listen = modes.add_parser("serve")
    listen.add_argument("repository", type=Path)
    listen.add_argument("socket", type=Path)
    client = modes.add_parser("transport")
    client.add_argument("socket", type=Path)
    client.add_argument("service", choices=["git-upload-pack", "git-receive-pack"])
    args = parser.parse_args()
    if args.mode == "init":
        initialize(args.repository, args.application_reference)
    elif args.mode == "serve":
        serve(args.repository, args.socket)
    else:
        transport(args.socket, args.service)

if __name__ == "__main__":
    main()
