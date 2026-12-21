"""Local, revision-checked household review cards. All callers use a trusted transport actor."""
import hashlib
import json
import re
import sqlite3
import subprocess
import time

STATES = ("Proposed", "Planning", "Awaiting Alex", "Approved for work", "In progress",
          "Ready to release", "Release approved", "Implemented")
MOVES = {
    "Proposed": ("Planning",), "Planning": ("Awaiting Alex",),
    "Awaiting Alex": ("Planning", "Approved for work", "Release approved"), "Approved for work": ("In progress",),
    "In progress": ("Planning", "Ready to release"), "Ready to release": ("In progress", "Release approved"),
    "Release approved": ("In progress",), "Implemented": (),
}


def clean(data, key, limit, required=True):
    value = data.get(key, "")
    if not isinstance(value, str) or len(value) > limit or (required and not value.strip()):
        raise ValueError("Invalid " + key)
    return value.strip()


def git(repo, *args):
    return subprocess.check_output(["git", "-c", "safe.directory="+str(repo), "--git-dir", str(repo), *args],
                                   stderr=subprocess.DEVNULL, timeout=20)


def connect(path):
    db = sqlite3.connect(path, timeout=5)
    db.row_factory = sqlite3.Row
    db.execute("PRAGMA foreign_keys=ON")
    db.executescript("""
        CREATE TABLE IF NOT EXISTS cards(
          id TEXT PRIMARY KEY, project TEXT NOT NULL, title TEXT NOT NULL, detail TEXT NOT NULL,
          state TEXT NOT NULL, version INTEGER NOT NULL, proposal TEXT, base TEXT, revision TEXT,
          target TEXT, digest TEXT, tests TEXT);
        CREATE TABLE IF NOT EXISTS events(
          seq INTEGER PRIMARY KEY, card TEXT NOT NULL REFERENCES cards(id), actor TEXT NOT NULL,
          action TEXT NOT NULL, body TEXT NOT NULL, at INTEGER NOT NULL);
        CREATE TABLE IF NOT EXISTS releases(
          card TEXT NOT NULL REFERENCES cards(id), version INTEGER NOT NULL, digest TEXT NOT NULL,
          revision TEXT NOT NULL, target TEXT NOT NULL, status TEXT NOT NULL, receipt TEXT,
          PRIMARY KEY(card,version));
    """)
    return db


def snapshot(db):
    return dict(states=STATES, cards=[dict(r) for r in db.execute("SELECT * FROM cards ORDER BY project,id")],
                events=[dict(r) for r in db.execute("SELECT * FROM events ORDER BY seq")],
                releases=[dict(r) for r in db.execute("SELECT * FROM releases ORDER BY card,version")])


def action(db, repo, actor, data, plans):
    if not isinstance(data, dict):
        raise ValueError("Expected an object")
    op = data.get("op", "list")
    if op == "list":
        return snapshot(db)
    key = clean(data, "id", 96)
    if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_.-]{0,95}", key):
        raise ValueError("Invalid ticket ID")
    with db:
        db.execute("BEGIN IMMEDIATE")
        card = db.execute("SELECT * FROM cards WHERE id=?", (key,)).fetchone()
        if op == "diff":
            if not card or not card["revision"]:
                raise ValueError("No linked revision")
            out = git(repo, "diff", "--no-ext-diff", "--no-textconv", card["base"], card["revision"], "--")
            if len(out) > 512000:
                raise ValueError("Diff too large for the board; inspect the linked Git revision")
            return dict(diff=out.decode(errors="replace"))
        if actor not in ("Alex", "Jarvis"):
            raise PermissionError("Signed owner required")
        if op == "create":
            if card:
                raise ValueError("Ticket already exists")
            db.execute("INSERT INTO cards(id,project,title,detail,state,version) VALUES(?,?,?,?,?,1)",
                       (key, clean(data,"project",100), clean(data,"title",160), clean(data,"detail",6000), STATES[0]))
            note = "Created"
        else:
            if not card or card["version"] != data.get("version"):
                raise ValueError("Card changed; refresh")
            if op == "comment":
                note = clean(data,"body",6000)
            elif op == "proposal":
                if card["state"] not in ("Planning","In progress","Ready to release"):
                    raise ValueError("Open the card for revision first")
                branch = clean(data,"branch",140)
                if not re.fullmatch(r"review/[a-zA-Z0-9_-]+",branch):
                    raise ValueError("Invalid proposal branch")
                revision = git(repo,"rev-parse","--verify","refs/heads/"+branch+"^{commit}").decode().strip()
                base = git(repo,"rev-parse","--verify","refs/heads/base^{commit}").decode().strip()
                git(repo,"merge-base","--is-ancestor",base,revision)
                digest = clean(data,"digest",64)
                if not re.fullmatch(r"[0-9a-f]{64}",digest):
                    raise ValueError("Expected sealed plan digest")
                target = clean(data,"target",100)
                db.execute("UPDATE cards SET proposal=?,base=?,revision=?,target=?,digest=?,tests=? WHERE id=?",
                           (branch,base,revision,target,digest,clean(data,"tests",3000),key))
                note = revision+" Â· "+target+" Â· "+digest
            elif op == "move":
                state = clean(data,"state",30)
                if state not in MOVES[card["state"]]:
                    raise ValueError("Invalid transition")
                if state in ("Approved for work","Release approved") and actor != "Alex":
                    raise PermissionError("Only Alex approves")
                if state == "Ready to release" and not card["revision"]:
                    raise ValueError("Link a tested proposal first")
                if state == "Release approved":
                    if not card["revision"] or not card["tests"]:raise ValueError("Link a tested proposal first")
                    if any(data.get(k)!=card[k] for k in ("digest","target","revision")):
                        raise ValueError("Release selection changed")
                    plans(card["digest"],card["revision"],card["target"])
                    db.execute("INSERT INTO releases VALUES(?,?,?,?,?,'approved',NULL)",
                               (key,card["version"]+1,card["digest"],card["revision"],card["target"]))
                if card["state"] == "Release approved":
                    result=db.execute("UPDATE releases SET status='withdrawn' WHERE card=? AND status='approved'",(key,))
                    if not result.rowcount:
                        raise ValueError("Release already claimed")
                db.execute("UPDATE cards SET state=? WHERE id=?",(state,key))
                note = state
            else:
                raise ValueError("Unknown operation")
            db.execute("UPDATE cards SET version=version+1 WHERE id=?",(key,))
        db.execute("INSERT INTO events(card,actor,action,body,at) VALUES(?,?,?,?,?)",
                   (key,actor,op,note,int(time.time())))
    return snapshot(db)
