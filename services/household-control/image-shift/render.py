"""Run one SDXL workflow against a transient, loopback-only ComfyUI process."""
import io
import json
from urllib.error import HTTPError
from workflow import build_graph, dimensions
import time
import uuid
from urllib.parse import urlencode
from urllib.request import ProxyHandler, HTTPRedirectHandler, build_opener, Request


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args):
        raise ValueError("Unexpected redirect from local image runtime")


class LocalRenderer:
    def __init__(self, port=8188):
        self.base = f"http://127.0.0.1:{int(port)}"
        self.http = build_opener(ProxyHandler({}), NoRedirect())

    def request(self, path, data=None, content_type="application/json", limit=1024 * 1024):
        request = Request(self.base + path, data=data, headers={"Content-Type": content_type})
        with self.http.open(request, timeout=10) as response:
            body = response.read(limit + 1) if limit is not None else response.read()
        if limit is not None and len(body) > limit:
            raise ValueError("Local image response too large")
        return body

    def upload_reference(self, content, edge, target=None):
        from PIL import Image, ImageOps
        with Image.open(io.BytesIO(content)) as image:
            if image.format not in ("PNG", "JPEG", "WEBP") or image.width * image.height > 40_000_000:
                raise ValueError("Unsupported drawing")
            normalized = ImageOps.exif_transpose(image).convert("RGBA")
            if edge is None and target is None:
                # Raw graphs can consume the original alpha channel and geometry.
                out = io.BytesIO()
                normalized.save(out,"PNG")
                width,height = normalized.size
            elif target:
                width, height = target
                normalized = ImageOps.contain(normalized,target,Image.Resampling.LANCZOS)
            else:
                if edge:
                    normalized.thumbnail((edge, edge))
                width, height = (max(64, (n + 7) // 8 * 8) for n in normalized.size)
            if target or edge is not None:
                canvas = Image.new("RGB", (width, height), "white")
                canvas.paste(normalized, ((width-normalized.width)//2, (height-normalized.height)//2), normalized)
                out = io.BytesIO()
                canvas.save(out, "PNG")
        boundary = uuid.uuid4().hex
        name = uuid.uuid4().hex + ".png"
        header = (f'--{boundary}\r\nContent-Disposition: form-data; name="image"; filename="{name}"'
                  '\r\nContent-Type: image/png\r\n\r\n').encode()
        result = json.loads(self.request("/upload/image", header + out.getvalue() + f"\r\n--{boundary}--\r\n".encode(),
                                         "multipart/form-data; boundary=" + boundary))
        if result.get("name") != name or result.get("type") != "input":
            raise ValueError("Unconfirmed reference upload")
        return name, (width,height)


    def render_job(self, prompt, reference, settings, cancelled=lambda: False):
        from PIL import Image
        if not isinstance(prompt, str) or not prompt.strip():
            raise ValueError("Missing image prompt")
        name = reference_size = None
        if reference:
            raw = "workflowJson" in settings
            name, reference_size = self.upload_reference(reference, None if raw else settings.get("edge",1024),
                                                         None if raw else dimensions(settings))
        graph, outputs = build_graph(prompt, settings, name, reference_size)
        if cancelled():
            raise InterruptedError("Image cancelled")
        try:
            response = json.loads(self.request("/prompt", json.dumps({"prompt":graph}).encode()))
        except HTTPError as error:
            raise ValueError("ComfyUI rejected the graph: "+error.read().decode(errors="replace")) from error
        key = str(uuid.UUID(response["prompt_id"]))
        timeout = float(settings.get("timeoutMs",1200000))/1000
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            if cancelled():
                self.request("/interrupt", b"{}")
                raise InterruptedError("Image cancelled")
            result = json.loads(self.request("/history/" + key,limit=None)).get(key)
            if result:
                break
            time.sleep(0.25)
        else:
            raise TimeoutError("Local image generation timed out")
        if result.get("status", {}).get("status_str") == "error":
            errors = [v for kind,v in result["status"].get("messages",[]) if kind=="execution_error"]
            raise RuntimeError("ComfyUI execution failed: "+str(errors[-1].get("exception_message") if errors else key))
        files, metadata = [], []
        for node_id in outputs if outputs is not None else result["outputs"]:
            for image in result["outputs"][str(node_id)].get("images",[]):
                if image.get("type") not in ("output","temp"):
                    raise ValueError("Unexpected ComfyUI output type")
                query = urlencode({k:image[k] for k in ("filename","subfolder","type")})
                data = self.request("/view?"+query, limit=None)
                with Image.open(io.BytesIO(data)) as picture:
                    fmt = str(settings.get("outputFormat") or picture.format).lower()
                    if fmt not in ("jpeg","png","webp"):
                        raise ValueError("Unsupported image delivery format: "+fmt)
                    if fmt != picture.format.lower():
                        out = io.BytesIO()
                        (picture.convert("RGB") if fmt=="jpeg" else picture).save(out,format=fmt.upper())
                        data = out.getvalue()
                    metadata.append(dict(node=str(node_id),width=picture.width,height=picture.height,format=fmt))
                files.append(data)
        if not files:
            raise ValueError("The selected workflow output nodes produced no images")
        # Keep the JSON text intact so JavaScript readers can replay 64-bit seeds exactly.
        receipt = dict(workflowJson=json.dumps(graph,separators=(",",":")),outputs=metadata,
                       timeoutMs=timeout*1000, referenceSize=reference_size, outputNodes=outputs)
        if name:
            receipt["referenceInput"] = name
            receipt["replayWorkflowJson"] = receipt["workflowJson"].replace(json.dumps(name),'"$reference"')
        if "workflowJson" not in settings:
            sampler=graph["5"]["inputs"]
            receipt["sampling"]={k:sampler[k] for k in ("steps","cfg","sampler_name","scheduler","denoise")}
            receipt["sampling"]["seed"]=str(sampler["seed"])
        return files, receipt

    def render(self, prompt, reference=None, *, cancelled=lambda:False, timeout=1200, **settings):
        """Compatibility entry point for the single-image runtime checks."""
        files,_ = self.render_job(prompt,reference,{"timeoutMs":timeout*1000,**settings},cancelled)
        return files[0]
