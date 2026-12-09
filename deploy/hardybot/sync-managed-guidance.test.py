import importlib.util
from pathlib import Path
import tempfile
import unittest

spec = importlib.util.spec_from_file_location('guidance', Path(__file__).with_name('sync-managed-guidance.py'))
m = importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)

class GuidanceTests(unittest.TestCase):
    def test_upgrade_then_preserve_agent_edits_and_unmanaged_skills(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp); source = root/'source'; workspace = root/'workspace'
            for base in [source, workspace]:
                (base/'skills/google').mkdir(parents=True)
            guide = workspace/'skills/google/SKILL.md'; guide.write_bytes(b'old')
            (source/'skills/google/SKILL.md').write_bytes(b'current')
            (workspace/'skills/task-spike').mkdir(); (workspace/'skills/task-spike/SKILL.md').write_bytes(b'my skill')
            updates, retained = m.plan(source, workspace, {'google':[m.digest(b'old')]})
            self.assertEqual(retained, [])
            for row in updates: (workspace/row['relative']).write_bytes(row['after'])
            self.assertEqual(guide.read_bytes(), b'current')
            self.assertEqual(m.plan(source, workspace), ([], []))
            guide.write_bytes(b'agent revision'); (source/'skills/google/SKILL.md').write_bytes(b'next')
            updates, retained = m.plan(source, workspace)
            self.assertEqual(retained, ['skills/google/SKILL.md']); self.assertEqual(updates, [])
            self.assertEqual((workspace/'skills/task-spike/SKILL.md').read_bytes(), b'my skill')

if __name__ == '__main__': unittest.main()
