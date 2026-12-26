"""Build the local FLUX.1-dev Q4 or SDXL graph or pass through an installed ComfyUI API workflow."""
import json
import math
import secrets
from fractions import Fraction


LIGHTNING = "sdxl_lightning_4step_lora.safetensors"
PRESETS = {
    "low": (4, 1.0, "sgm_uniform", LIGHTNING),
    "medium": (12, 4.0, "normal", None),
    "high": (24, 6.0, "normal", None),
    "xhigh": (32, 7.0, "normal", None),
    "max": (40, 7.5, "normal", None),
}


def positive_int(value, label):
    if isinstance(value, bool) or not str(value).isdecimal() or int(value) < 1:
        raise ValueError(f"{label} must be a positive integer")
    return int(value)


def dimensions(settings):
    size = settings.get("size")
    width, height = settings.get("width"), settings.get("height")
    if size and size != "auto":
        x, y = str(size).lower().split("x")
        width = x if width is None else width
        height = y if height is None else height
    if width is None and height is None and not any(settings.get(k) for k in ("resolution","aspectRatio")):
        return None
    ratio = Fraction(str(settings.get("aspectRatio", "1:1")).replace(":", "/"))
    if ratio <= 0:
        raise ValueError("aspectRatio must be positive")
    if width is None and height is None:
        resolution = str(settings.get("resolution", "1K")).upper()
        edge = positive_int(resolution.removesuffix("K"), "resolution") * (1024 if resolution.endswith("K") else 1)
        if ratio >= 1:
            width = edge
        else:
            height = edge
    if width is not None:
        width = positive_int(width, "width")
    if height is not None:
        height = positive_int(height, "height")
    width = width or math.ceil(height * ratio)
    height = height or math.ceil(width / ratio)
    return ((width+7)//8*8, (height+7)//8*8)


def node(kind, **inputs):
    return {"class_type": kind, "inputs": inputs}


def build_graph(prompt, settings, reference_name, reference_size):
    """Return the exact API graph and any explicitly selected output nodes."""
    if "workflowJson" in settings:
        graph = json.loads(settings["workflowJson"])
        if not isinstance(graph, dict) or not graph:
            raise ValueError("workflowJson must contain a ComfyUI API prompt object")
        def substitute(value):
            if value == "$prompt":
                return prompt
            if value == "$reference":
                if not reference_name:
                    raise ValueError("This workflow requires a reference image")
                return reference_name
            if isinstance(value, list):
                return [substitute(v) for v in value]
            if isinstance(value, dict):
                return {k:substitute(v) for k,v in value.items()}
            return value
        for entry in graph.values():
            entry["inputs"] = substitute(entry["inputs"])
        return graph, settings.get("outputNodes")

    valid = {"model","device","guidance","quality","fast","steps","cfg","sampler","scheduler","seed","denoise","negative","width","height",
             "size","aspectRatio","resolution","batch_size","checkpoint","lora","lora_strength","lora_clip_strength",
             "vae","timeoutMs","outputFormat","edge","outputNodes"}
    unknown = settings.keys() - valid
    if unknown:
        raise ValueError("Unknown preset inputs: "+", ".join(sorted(unknown))+". Use workflowJson for custom node inputs.")
    family = settings.get("model", "sdxl" if settings.get("checkpoint") or settings.get("lora")==LIGHTNING else "flux-q4")
    if family not in ("flux-q4","sdxl"):
        raise ValueError("Expected flux-q4 or sdxl")
    flux = family == "flux-q4"
    quality = settings.get("quality", "auto")
    if flux and quality == "auto":
        quality = "low" if settings.get("fast") else "high"
    if quality == "auto":
        quality = "high" if settings.get("fast") is False else "low"
    if quality not in PRESETS:
        raise ValueError("Unknown quality preset: "+str(quality))
    steps, cfg, scheduler, lora = PRESETS[quality]
    if "fast" in settings:
        lora = LIGHTNING if settings["fast"] else None
    lora = settings.get("lora", lora)
    if flux:
        if settings.get("checkpoint") or settings.get("lora")==LIGHTNING:
            raise ValueError("Use the SDXL model for SDXL checkpoints and Lightning")
        lora = settings.get("lora")
        steps = {"low":12,"medium":18,"high":24,"xhigh":32,"max":40}[quality]
        cfg, scheduler = 1.0, "simple"
    seed = settings.get("seed")
    if seed is None:
        seed = secrets.randbits(52)
    elif isinstance(seed, bool) or not str(seed).isdecimal():
        raise ValueError("seed must be a non-negative integer or exact decimal string")
    width, height = reference_size or dimensions(settings) or (settings.get("edge",1024),)*2
    batch = positive_int(settings.get("batch_size",1),"batch_size")
    graph = {"1": node("CheckpointLoaderSimple",ckpt_name=settings.get("checkpoint","sd_xl_base_1.0.safetensors"))}
    model, clip, vae = ["1",0], ["1",1], ["1",2]
    if flux:
        graph = {
            "1": node("UnetLoaderGGUF",unet_name="flux1-dev-Q4_K_S.gguf"),
            "12": node("DualCLIPLoaderGGUF",clip_name1="clip_l.safetensors",clip_name2="t5-v1_1-xxl-encoder-Q8_0.gguf",type="flux"),
            "13": node("VAELoader",vae_name="ae.safetensors"),
        }
        clip,vae = ["12",0],["13",0]
    if lora:
        args = dict(model=model,lora_name=lora,strength_model=settings.get("lora_strength",1.0))
        if "lora_clip_strength" in settings:
            graph["9"] = node("LoraLoader",**args,clip=clip,strength_clip=settings["lora_clip_strength"])
            clip = ["9",1]
        else:
            graph["9"] = node("LoraLoaderModelOnly",**args)
        model = ["9",0]
    if settings.get("vae"):
        graph["10"] = node("VAELoader",vae_name=settings["vae"])
        vae = ["10",0]
    graph["2"] = node("CLIPTextEncode",text=prompt,clip=clip)
    graph["3"] = node("CLIPTextEncode",text=settings.get("negative",""),clip=clip)
    positive = ["2",0]
    if flux:
        graph["14"] = node("FluxGuidance",conditioning=positive,guidance=settings.get("guidance",3.5))
        positive = ["14",0]
        if not settings.get("negative"):
            graph["3"] = node("ConditioningZeroOut",conditioning=["2",0])
    latent = ["4",0]
    if reference_name:
        graph["8"] = node("LoadImage",image=reference_name)
        graph["4"] = node("VAEEncode",pixels=["8",0],vae=vae)
        if batch != 1:
            graph["11"] = node("RepeatLatentBatch",samples=latent,amount=batch)
            latent = ["11",0]
    else:
        graph["4"] = node("EmptySD3LatentImage" if flux else "EmptyLatentImage",width=width,height=height,batch_size=batch)
    graph["5"] = node("KSampler",model=model,seed=int(seed),steps=settings.get("steps",steps),
                      cfg=settings.get("cfg",cfg),sampler_name=settings.get("sampler","euler"),
                      scheduler=settings.get("scheduler",scheduler),positive=positive,negative=["3",0],
                      latent_image=latent,denoise=settings.get("denoise",0.52 if reference_name else 1.0))
    graph["6"] = node("VAEDecode",samples=["5",0],vae=vae)
    graph["7"] = node("SaveImage",images=["6",0],filename_prefix="jarvis")
    return graph, settings.get("outputNodes",["7"])
