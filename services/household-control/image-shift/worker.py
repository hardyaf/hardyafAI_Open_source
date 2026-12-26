"""Serial local image worker. Ordinary work uses the second GPU with bounded residency and never controls chat services."""
import argparse
from contextlib import contextmanager
from datetime import datetime, time as wall_time
from fcntl import flock, LOCK_EX, LOCK_NB
import json
import os
from pathlib import Path
import signal
import socket
import sqlite3
import subprocess
import sys
import tempfile
import time
from zoneinfo import ZoneInfo
from render import LocalRenderer


def in_window(file, now=None):
    try:
        window = json.loads(file.read_bytes())
        if not window.get("enabled", True):
            return False
        local = (now or datetime.now().astimezone()).astimezone(ZoneInfo(window["timezone"])).time()
        start, end = (wall_time.fromisoformat(window[key]) for key in ("start", "end"))
        return start <= local < end if start <= end else local >= start or local < end
    except (OSError, KeyError, TypeError, ValueError):
        return False


@contextmanager
def engine(rt, directory, threads, device="cuda"):
    if device not in ("cuda","cpu"):
        raise ValueError("Expected cuda or explicit cpu")
    gpu = device=="cuda"
    for name in ("input","output","user","temp"):
        (directory / name).mkdir()
    with socket.socket() as check:
        check.bind(("127.0.0.1",0))
        port = check.getsockname()[1]
    env = {**os.environ, "PYTHONPATH":str(rt/"extra"),"CUDA_DEVICE_ORDER":"PCI_BUS_ID","CUDA_VISIBLE_DEVICES":"1" if gpu else "", "HIP_VISIBLE_DEVICES":"", "HF_HUB_OFFLINE":"1",
           "OMP_NUM_THREADS":str(threads), "MKL_NUM_THREADS":str(threads), "OPENBLAS_NUM_THREADS":"1"}
    command = [str(rt / "venv/bin/python"), "main.py", "--listen","127.0.0.1","--port",str(port),
               "--disable-auto-launch","--disable-api-nodes"]
    command.extend(["--disable-dynamic-vram","--lowvram","--disable-smart-memory","--reserve-vram","1.5"] if gpu else ["--cpu"])
    for name in ("input","output","user","temp"):
        command.extend(["--"+name+"-directory", str(directory / name)])
    with tempfile.TemporaryFile() as log:
        proc = subprocess.Popen(command, cwd=rt/"ComfyUI", env=env, stdout=log, stderr=subprocess.STDOUT,
                                start_new_session=True)
        try:
            client = LocalRenderer(port)
            until = time.monotonic()+120
            while time.monotonic()<until:
                if proc.poll() is not None:
                    log.seek(0)
                    raise RuntimeError("Local image runtime failed to start: "+log.read()[-500:].decode(errors="replace"))
                try:
                    stats = json.loads(client.request("/system_stats"))
                    if [d["type"] for d in stats["devices"]] != [device]:
                        raise RuntimeError("Local image runtime device mismatch")
                    break
                except OSError:
                    time.sleep(0.25)
            else:
                raise TimeoutError("Local image runtime did not become ready")
            yield client
        finally:
            if proc.poll() is None:
                os.killpg(proc.pid,signal.SIGTERM)
                try: proc.wait(5)
                except subprocess.TimeoutExpired:
                    os.killpg(proc.pid,signal.SIGKILL)
                    proc.wait()


def millis():
    return round(time.time()*1000)


def initialize_queue(db):
    schema = "\n".join(json.loads((Path(__file__).parents[1]/"src/image-shift/schema.json").read_text()))
    try:
        db.execute("PRAGMA foreign_keys=ON")
        db.executescript("BEGIN IMMEDIATE;\n"+schema)
        columns = {row[1] for row in db.execute("PRAGMA table_info(image_requests)")}
        if "options" not in columns:
            db.execute("ALTER TABLE image_requests ADD COLUMN options TEXT")
        db.commit()
    except BaseException:
        db.rollback()
        raise


def refresh_catalog(db, renderer):
    nodes = json.loads(renderer.request("/object_info",limit=None))
    if not nodes:
        raise RuntimeError("ComfyUI returned an empty node catalog")
    try:
        db.execute("BEGIN IMMEDIATE")
        db.execute("DELETE FROM image_node_catalog")
        db.executemany("INSERT INTO image_node_catalog VALUES(?,?)",
                       ((name,json.dumps(info)) for name,info in nodes.items()))
        db.commit()
    except BaseException:
        db.rollback()
        raise


def cycle(db, state, runtime, window, threads):
    now = millis()
    # A caller that vanished (including a restarted Gateway) cannot receive a native completion.
    db.execute("UPDATE image_requests SET state='cancelled',cancel=1,reference=NULL WHERE state IN ('reserved','pending','approved') AND COALESCE(heartbeat,created)<?",(now-120000,))
    db.execute("DELETE FROM image_requests WHERE state IN ('complete','cancelled','failed') AND updated<?",(now-86400000,))
    row = db.execute("SELECT id,prompt,reference,options FROM image_requests WHERE cancel=0 AND heartbeat>? AND (state='approved' OR (state='pending' AND ?)) ORDER BY created LIMIT 1",
                     (now-60000,in_window(window))).fetchone()
    if row is None:
        return False
    key,prompt,reference,stored_options = row
    if not db.execute("UPDATE image_requests SET state='rendering',updated=? WHERE id=? AND cancel=0 AND state IN ('approved','pending')",(now,key)).rowcount:
        return False
    def cancelled():
        current = db.execute("SELECT cancel,heartbeat FROM image_requests WHERE id=?",(key,)).fetchone()
        return not current or current[0] or current[1] < millis()-120000
    try:
        settings = json.loads(stored_options) if stored_options else {}
        with tempfile.TemporaryDirectory(dir=state) as temp, engine(runtime,Path(temp),threads,settings.get("device","cuda")) as renderer:
            refresh_catalog(db,renderer)
            files,receipt = renderer.render_job(prompt,reference,settings,cancelled)
            receipt["device"]=settings.get("device","cuda")
        if cancelled():
            raise InterruptedError()
        # Publish completion only when every image and its receipt can be read together.
        db.execute("BEGIN IMMEDIATE")
        saved = db.execute("UPDATE image_requests SET state='complete',output=?,reference=NULL,updated=? WHERE id=? AND cancel=0",
                           (files[0],millis(),key)).rowcount
        if not saved:
            raise InterruptedError()
        db.executemany("INSERT INTO image_extra_outputs(job,ordinal,bytes) VALUES(?,?,?)",
                       ((key,i,data) for i,data in enumerate(files[1:],1)))
        db.execute("INSERT INTO image_render_receipts SELECT id,chat,?,? FROM image_requests WHERE id=?",
                   (millis(),json.dumps(receipt),key))
        db.commit()
    except InterruptedError:
        db.rollback()
        db.execute("UPDATE image_requests SET state='cancelled',reference=NULL,updated=? WHERE id=?",(millis(),key))
    except Exception as error:
        db.rollback()
        print("Local image job failed:",type(error).__name__,file=sys.stderr,flush=True)
        db.execute("UPDATE image_requests SET state='failed',error=?,reference=NULL,updated=? WHERE id=?",
                   (str(error),millis(),key))
    return True


def main():
    parser=argparse.ArgumentParser()
    parser.add_argument("--state",required=True,type=Path)
    parser.add_argument("--runtime",required=True,type=Path)
    parser.add_argument("--window",required=True,type=Path)
    parser.add_argument("--threads",type=int,default=6)
    args=parser.parse_args()
    if args.threads<1:parser.error("threads must be positive")
    def shutdown(_signal, _frame):
        raise SystemExit(0)
    signal.signal(signal.SIGTERM, shutdown)
    os.umask(0o077)
    args.state.mkdir(mode=0o700,parents=True,exist_ok=True)
    with (args.state/"worker.lock").open("a") as lock:
        flock(lock,LOCK_EX|LOCK_NB)
        db=sqlite3.connect(args.state/"requests.sqlite",isolation_level=None,timeout=5)
        initialize_queue(db)
        db.execute("UPDATE image_requests SET state='failed',error='Local image worker restarted.',reference=NULL,updated=? WHERE state='rendering'",(millis(),))
        with tempfile.TemporaryDirectory(dir=args.state) as temp, engine(args.runtime,Path(temp),args.threads) as renderer:
            refresh_catalog(db,renderer)
        while True:
            if not cycle(db,args.state,args.runtime,args.window,args.threads):time.sleep(0.5)


if __name__=="__main__":main()
