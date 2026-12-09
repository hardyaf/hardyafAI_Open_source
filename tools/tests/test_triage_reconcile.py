import importlib.util,tempfile,unittest
from pathlib import Path
path=Path(__file__).resolve().parents[2]/'skills/gog/scripts/reconcile-triage.py'
spec=importlib.util.spec_from_file_location('triage_reconcile',path);helper=importlib.util.module_from_spec(spec);spec.loader.exec_module(helper)
class ReconcileTests(unittest.TestCase):
    def test_saved_rows_override_stale_pending_without_changing_classifications(self):
        with tempfile.TemporaryDirectory() as name:
            root=Path(name);(root/'parts').mkdir();(root/'queue.txt').write_text('first\nsecond\nthird\nsecond\n');(root/'parts/done.md').write_text('| messageId | Tag |\n| --- | --- |\n| first | READ |\n| second | PROMO |\n');(root/'done_ids.txt').write_text('first\n');(root/'pending.txt').write_text('second\nthird\n')
            original=(root/'parts/done.md').read_bytes();preview=helper.reconcile(root);self.assertEqual(preview['saved'],2);self.assertFalse(preview['applied']);self.assertEqual((root/'pending.txt').read_text(),'second\nthird\n')
            helper.reconcile(root,True);self.assertEqual((root/'pending.txt').read_text(),'third\n');self.assertEqual((root/'done_ids.txt').read_text(),'first\nsecond\n');self.assertEqual((root/'parts/done.md').read_bytes(),original)
            self.assertEqual(helper.reconcile(root,True),{'queue':3,'saved':2,'pending':1,'applied':True,'classificationsChanged':False,'mailboxChanged':False})
    def test_invalid_queue_never_rewrites_existing_files(self):
        with tempfile.TemporaryDirectory() as name:
            root=Path(name);(root/'parts').mkdir();(root/'queue.txt').write_text('ID with unexpected spaces\n');(root/'parts/done.md').write_text('');(root/'pending.txt').write_text('retain\n')
            with self.assertRaises(ValueError):helper.reconcile(root,True)
            self.assertEqual((root/'pending.txt').read_text(),'retain\n')
if __name__=='__main__':unittest.main()
