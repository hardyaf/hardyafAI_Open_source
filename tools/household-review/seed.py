"""Import the originating household ticket and retain existing board edits."""
import json,os,sys,time
from pathlib import Path
from board import connect

os.umask(0o077)
config,ticket=[json.loads(Path(p).read_bytes()) for p in sys.argv[1:3]]
with connect(config['database']) as db:
    db.execute("INSERT OR IGNORE INTO cards(id,project,title,detail,state,version) VALUES(?,?,?,?,'Proposed',1)",
               (ticket['id'],ticket['project'],ticket['title'],ticket['detail']))
    if sys.argv[3:]==['verified'] and not db.execute("SELECT 1 FROM events WHERE card=? AND action='bootstrap'",(ticket['id'],)).fetchone():
        db.execute("UPDATE cards SET state='Implemented',version=version+1 WHERE id=?",(ticket['id'],))
        db.execute("INSERT INTO events(card,actor,action,body,at) VALUES(?,'Release service','bootstrap',?,?)",
                   (ticket['id'],'Owner launcher verified the installed release and workshop source.',int(time.time())))
