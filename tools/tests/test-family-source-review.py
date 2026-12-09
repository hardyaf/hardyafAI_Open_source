import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time
import unittest

TOOL = Path(__file__).resolve().parents[1] / "family-source-review.py"

class ReviewTest(unittest.TestCase):
    def test_push_fetch_and_protected_refs(self):
        with tempfile.TemporaryDirectory() as name:
            root = Path(name)
            source, repo, socket = root / "reference", root / "review.git", root / "review.sock"
            source.mkdir()
            (source / "app.txt").write_text("base\n")
            env = dict(os.environ, HOME=name, GIT_CONFIG_NOSYSTEM="1", GIT_CONFIG_GLOBAL="/dev/null")
            def run(args, *, cwd=root, check=True):
                return subprocess.run(args, cwd=cwd, env=env, capture_output=True, check=check, timeout=12, text=True)
            run([sys.executable, TOOL, "init", repo, source])
            listener = subprocess.Popen([sys.executable, TOOL, "serve", repo, socket], env=env)
            try:
                for _ in range(100):
                    if socket.exists(): break
                    self.assertIsNone(listener.poll())
                    time.sleep(.025)
                uri = f"ext::{sys.executable} {TOOL} transport {socket} %S"
                client = ["git","-c","protocol.ext.allow=always"]
                run(client + ["clone", uri, "lab"])
                lab = root / "lab"
                base = run(["git","rev-parse","HEAD"],cwd=lab).stdout
                (lab / "app.txt").write_text("review me\n")
                run(["git","-c","user.name=Jarvis","-c","user.email=jarvis@localhost","commit","-am","Sample proposal"],cwd=lab)
                run(client + ["push","origin","HEAD:refs/heads/review/calendar"],cwd=lab)
                for target in ["HEAD:refs/heads/base","HEAD:refs/tags/release",":refs/heads/review/calendar"]:
                    self.assertNotEqual(run(client + ["push","origin",target],cwd=lab,check=False).returncode,0)
                run(["git","init","owner"])
                owner = root / "owner"
                run(["git","fetch",repo,"refs/heads/review/calendar"],cwd=owner)
                self.assertEqual(run(["git","show","FETCH_HEAD:app.txt"],cwd=owner).stdout,"review me\n")
                self.assertEqual(run(["git","--git-dir",repo,"rev-parse","refs/heads/base"]).stdout,base)
                self.assertEqual((source / "app.txt").read_text(),"base\n")
            finally:
                listener.terminate()
                listener.wait(timeout=5)

if __name__ == "__main__":
    unittest.main()
