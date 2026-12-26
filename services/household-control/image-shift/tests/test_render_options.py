"""Regression tests for chat render options, existing queues and exact ComfyUI graphs."""
import io
import json
from pathlib import Path
import sqlite3
import sys
import tempfile
import unittest
from unittest.mock import patch
from contextlib import contextmanager

sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from workflow import build_graph, dimensions
from worker import initialize_queue, cycle, millis
from render import LocalRenderer


def graph(options):
    return build_graph("Test drawing",options,None,None)[0]


class RenderControls(unittest.TestCase):
    def test_flux_default_and_reference(self):
        g=graph({})
        self.assertEqual(g["1"]["class_type"],"UnetLoaderGGUF")
        self.assertEqual(g["12"]["inputs"]["type"],"flux")
        self.assertEqual(g["4"]["class_type"],"EmptySD3LatentImage")
        self.assertEqual(g["5"]["inputs"]["positive"],["14",0])
        self.assertEqual(g["14"]["inputs"]["guidance"],3.5)
        self.assertNotIn("9",g)
        edited=build_graph("new",{"guidance":4.25},"photo.png",(768,512))[0]
        self.assertEqual(edited["4"]["inputs"]["vae"],["13",0])
        self.assertEqual(edited["14"]["inputs"]["guidance"],4.25)
        with self.assertRaises(ValueError):graph({"model":"flux-q4","lora":"sdxl_lightning_4step_lora.safetensors"})

    def test_default_and_overrides(self):
        for options in ({},{"quality":"auto"},{"quality":"low"}):
            g=graph(dict(options,model="sdxl"))
            self.assertEqual((g["5"]["inputs"]["steps"],g["5"]["inputs"]["cfg"],g["5"]["inputs"]["scheduler"]),(4,1,"sgm_uniform"))
            self.assertIn("9",g)
        for quality,steps in (("medium",12),("high",24),("xhigh",32),("max",40)):
            g=graph({"model":"sdxl","quality":quality})
            self.assertEqual(g["5"]["inputs"]["steps"],steps)
            self.assertNotIn("9",g)
        settings={"quality":"high","steps":63,"cfg":8.25,"seed":"18446744073709551615","negative":"watermark",
                  "sampler":"heun","scheduler":"karras","denoise":0.77,"lora":"another.safetensors",
                  "lora_strength":0.7,"lora_clip_strength":-0.5,"vae":"my-vae","checkpoint":"my-checkpoint","batch_size":3}
        g=graph(settings)
        for key,value in (("steps",63),("cfg",8.25),("seed",2**64-1),("denoise",0.77),("scheduler","karras"),("sampler_name","heun")):
            self.assertEqual(g["5"]["inputs"][key],value)
        self.assertEqual(g["9"]["inputs"]["strength_clip"],-0.5)
        self.assertEqual(g["6"]["inputs"]["vae"],["10",0])
        self.assertEqual(g["3"]["inputs"]["text"],"watermark")
        self.assertEqual(g["4"]["inputs"]["batch_size"],3)

    def test_geometry(self):
        for opts,target in (({"resolution":"2K"},(2048,2048)),({"size":"3840x2160"},(3840,2160)),
                           ({"aspectRatio":"9:20","resolution":"4K"},(1848,4096)),({"width":640,"height":320},(640,320)),
                           ({"size":"1023x1025"},(1024,1032))):
            self.assertEqual(dimensions(opts),target)
        self.assertIsNone(dimensions({}))

    def test_custom_workflow_uses_installed_node_inputs(self):
        api={"41":{"class_type":"AnyInstalledNode","inputs":{"text":"$prompt","image":"$reference","custom":-15,"seed":2**64-1}}}
        g,outputs=build_graph("test",{"workflowJson":json.dumps(api),"outputNodes":["42"]},"signed.png",(16,32))
        self.assertEqual(g["41"]["inputs"],dict(text="test",image="signed.png",custom=-15,seed=2**64-1))
        self.assertEqual(outputs,["42"])

    def test_worker_starts_first_on_legacy_db_and_completes_batch_atomically(self):
        with tempfile.TemporaryDirectory() as d:
            path=Path(d)
            db=sqlite3.connect(path/"requests.sqlite",isolation_level=None)
            self.addCleanup(db.close)
            db.execute("CREATE TABLE image_requests(id TEXT PRIMARY KEY, chat,speaker,state,prompt,reference,output,cancel DEFAULT 0,heartbeat,created,updated,error)")
            stamp=millis()
            db.execute("INSERT INTO image_requests(id,chat,state,prompt,heartbeat,created) VALUES('x','family','approved','hello',?,?)",(stamp,stamp))
            initialize_queue(db)
            initialize_queue(db)
            class Fake:
                def request(self,path,limit=None):
                    return b'{"KSampler":{"input":{}}}'
                def render_job(self,prompt,ref,opts,cancel):
                    assert opts=={} and not cancel()
                    return [b"one",b"two"],{"sampling":{"seed":"42"}}
            @contextmanager
            def engine(*args):
                yield Fake()
            with patch("worker.engine",engine):
                self.assertTrue(cycle(db,path,None,path/"hours",1))
            self.assertEqual(db.execute("SELECT state,output FROM image_requests").fetchone(),("complete",b"one"))
            self.assertEqual(db.execute("SELECT bytes FROM image_extra_outputs").fetchone(),(b"two",))
            db.execute("DELETE FROM image_requests")
            self.assertEqual(db.execute("SELECT count(*) FROM image_extra_outputs").fetchone(),(0,))
            self.assertEqual(db.execute("SELECT chat FROM image_render_receipts").fetchone(),("family",))

    def test_reference_geometry_before_vae_encode(self):
        from PIL import Image
        from email.parser import BytesParser
        class Capture(LocalRenderer):
            def request(self,path,data,content_type):
                body=BytesParser().parsebytes(b'Content-Type: '+content_type.encode()+b'\r\n\r\n'+data)
                part=body.get_payload(0)
                image=Image.open(io.BytesIO(part.get_payload(decode=True)))
                self.size,self.mode=image.size,image.mode
                return json.dumps(dict(name=part.get_filename(),type="input")).encode()
        client=Capture()
        content=io.BytesIO()
        Image.new("RGBA",(160,320)).save(content,"PNG")
        _,dims=client.upload_reference(content.getvalue(),1024,(512,256))
        self.assertEqual(client.size,(512,256))
        g,_=build_graph("edit",{"batch_size":2},"upload.png",dims)
        self.assertEqual(g["11"]["inputs"]["amount"],2)
        self.assertEqual(g["4"]["class_type"],"VAEEncode")
        client.upload_reference(content.getvalue(),None)
        self.assertEqual((client.size,client.mode),((160,320),"RGBA"))


if __name__=="__main__":
    unittest.main()
