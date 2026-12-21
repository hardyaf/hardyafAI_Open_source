"""Rehearse proposal, approval, release, verification and rollback using disposable files."""
import json
from pathlib import Path
import sqlite3
import subprocess
import tempfile
from board import action,connect
from releases import digest,publish,revision,run,inspect
from server import sealed
from web_release import prepare,install,PREFIX
from promotion import run_next

def rehearsal():
    with tempfile.TemporaryDirectory() as tmp:
        d=Path(tmp)
        roots=[d/s for s in ('source','installed','reference')]
        name=PREFIX+'src/styles.css';asset=PREFIX+'dist/styles.css'
        for r in roots:
            for p in [name,asset]:
                (r/p).parent.mkdir(parents=True);(r/p).write_bytes(b'body { color: black }\n')
        old=(roots[0]/name).read_bytes();new=b'body { color: #203048 }\n'
        work=d/'work'
        subprocess.run(['git','init','-qb','base',str(work)],check=True)
        def commit(message):
            subprocess.run(['git','-C',str(work), 'add','.'],check=True)
            subprocess.run(['git','-C',str(work),'-c','user.name=Jarvis','-c','user.email=jarvis@localhost','commit','-qm',message],check=True)
        for p in (name,asset):(work/p).parent.mkdir(parents=True);(work/p).write_bytes(old)
        commit('baseline')
        repo=d/'review.git'
        subprocess.run(['git','clone','-q','--bare',str(work),str(repo)],check=True)
        subprocess.run(['git','-C',str(work),'switch','-qc','review/contrast'],check=True)
        (work/name).write_bytes(new);commit('Improve chat text contrast')
        subprocess.run(['git','-C',str(work),'push','-q',str(repo),'HEAD:refs/heads/review/contrast'],check=True)
        idx=d/'index.json';idx.write_text(json.dumps({'application/'+p:digest(old) for p in (name,asset)}))
        plans=d/'plans';plans.mkdir()
        result=prepare(repo,'review/contrast',plans)
        db=connect(d/'board.sqlite')
        def call(actor,op,**kw):
            row=db.execute('select version from cards').fetchone()
            return action(db,repo,actor,dict(id='HH-TEST',version=row[0] if row else 0,op=op,**kw),lambda h,r,t:sealed(plans,h,r,t))
        call('Jarvis','create',title='Chat contrast',project='Interface',detail='Readback the served asset')
        for actor,state in [('Jarvis','Planning'),('Jarvis','Awaiting Alex'),('Alex','Approved for work'),('Jarvis','In progress')]:call(actor,'move',state=state)
        call('Jarvis','proposal',branch='review/contrast',tests='Rendered and inspected',target='web',digest=result['digest'])
        call('Jarvis','move',state='Ready to release')
        call('Alex','move',state='Release approved',**result)
        row=db.execute('select * from releases').fetchone()
        plan=sealed(plans,row['digest'],row['revision'],row['target'])
        files={p:digest(new) for p in (name,asset)}
        record=dict(component='web',build=row['revision'])
        def worker(row):
            for _ in range(2):install(plan,plans,roots,idx,d/'backups')
            install(plan,plans,roots,idx,d/'backups',True)
            publish(repo,record,roots[1],files)
            return dict(target='web',revision=row['revision'],verified=True,visibility=inspect(repo,record,roots[1],files)['state'])
        assert run_next(db,plans,web=worker)
        assert not run_next(db,plans,web=worker)
        assert db.execute('SELECT state FROM cards').fetchone()[0]=='Implemented'
        assert inspect(repo,record,roots[1],files)['state']=='verified'
        # An approved revert is another reviewed change whose preimage is the current release.
        reverse=dict(plan,files={'styles.css':{'before':digest(new),'after':digest(old)}})
        (plans/(digest(old)+'.blob')).write_bytes(old)
        install(reverse,plans,roots,idx,d/'reverse');install(reverse,plans,roots,idx,d/'reverse',True)
        print(json.dumps(dict(review=True,approval=True,apply=True,idempotent=True,visibility=True,rollback=True)))
if __name__=='__main__':rehearsal()
