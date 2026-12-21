import hashlib
import json
from pathlib import Path
import subprocess
import tempfile
import unittest

import board
import releases
import server


class ReviewTests(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root=Path(self.temp.name)
        self.repo=self.root/'review.git'
        subprocess.run(['git','init','--bare','-q',str(self.repo)],check=True)
        tree=releases.run(self.repo,'mktree',body=b'').decode().strip()
        base=releases.run(self.repo,'-c','user.name=Test','-c','user.email=test@localhost','commit-tree',tree,'-m','base').decode().strip()
        releases.run(self.repo,'update-ref','refs/heads/base',base)
        self.db=board.connect(self.root/'board.db')
        self.addCleanup(self.db.close)
        self.target=self.root/'files'
        self.target.mkdir()
        self.file=self.target/'sample'
        self.file.write_text('version one')
        self.record={'component':'household','build':'one'}
        self.files={'sample':releases.digest(self.file.read_bytes())}

    def publish(self):
        return releases.publish(self.repo,self.record,self.target,self.files)

    def test_publication_rollback_and_stale_checkout(self):
        before=self.publish()
        self.assertEqual(before,self.publish())
        releases.run(self.repo,'update-ref','refs/heads/review/keep',before)
        self.file.write_text('two')
        self.assertEqual(releases.inspect(self.repo,self.record,self.target,self.files)['state'],'observation unavailable')
        files={'sample':releases.digest(self.file.read_bytes())}
        record=dict(self.record,build='two')
        self.assertEqual(releases.inspect(self.repo,record,self.target,files)['state'],'source visibility pending')
        after=releases.publish(self.repo,record,self.target,files)
        self.assertNotEqual(after,before)
        self.file.write_text('version one')
        self.assertEqual(before,self.publish())
        self.assertEqual(releases.inspect(self.repo,self.record,self.target,self.files)['source'],before)
        self.assertEqual(releases.revision(self.repo,'refs/heads/review/keep'),before)
        self.assertEqual(releases.run(self.repo,'show','base:sample'),b'version one')

    def test_card_and_exact_release(self):
        source=self.publish()
        releases.run(self.repo,'update-ref','refs/heads/review/demo',source)
        def call(actor,op,**fields):
            card=self.db.execute('SELECT version FROM cards').fetchone()
            return board.action(self.db,self.repo,actor,dict(id='HH-DEMO',version=card[0] if card else 0,op=op,**fields),
                                lambda p,r,t:server.sealed(self.root,p,r,t))
        call('Jarvis','create',project='Home',title='Demo',detail='Check receipt')
        call('Jarvis','move',state='Planning')
        call('Jarvis','move',state='Awaiting Alex')
        with self.assertRaises(PermissionError):call('Jarvis','move',state='Approved for work')
        call('Alex','move',state='Approved for work')
        call('Jarvis','move',state='In progress')
        raw=json.dumps(dict(target='web',revision=source)).encode()
        sha=hashlib.sha256(raw).hexdigest()
        (self.root/(sha+'.json')).write_bytes(raw)
        call('Jarvis','proposal',branch='review/demo',tests='Passed',target='web',digest=sha)
        call('Jarvis','move',state='Ready to release')
        with self.assertRaises(ValueError):call('Alex','move',state='Release approved',target='web',revision=source,digest='0'*64)
        call('Alex','move',state='Release approved',target='web',revision=source,digest=sha)
        with board.connect(self.root/'board.db') as reopened:
            self.assertEqual(board.snapshot(reopened)['releases'][0]['status'],'approved')
        call('Alex','move',state='In progress')
        self.assertEqual(board.snapshot(self.db)['releases'][0]['status'],'withdrawn')


if __name__=='__main__':
    unittest.main()
