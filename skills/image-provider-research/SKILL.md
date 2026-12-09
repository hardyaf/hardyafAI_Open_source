---
name: image-provider-research
description: Draw an original picture, bring an uploaded drawing to life, review a candidate before sending it, or research a local image model for Hardy Home.
---

# Family drawings

Use the native `image_generate` tool with the household local provider. Ordinary pictures start automatically on CPU and system RAM. Deliver the finished image to the requesting conversation. Keep the original upload intact. For an edit of the single drawing attached to this turn, pass `image="current-upload"`. If there are several drawings, use the selected attachment's exact artifact ID. For a drawing already in the workshop, pass its image path. The current SDXL workflow edits one reference at a time.

Show completed art immediately unless the requester asks to review it first. For review, set `deliveryMode="review"` on the original generation, inspect the native held candidate, then use the tool's deliver or revise action. The family should only see the released candidate.

Use `hardy-local/sdxl-idle` when the requester wants an idle window. A pending image can be started manually or stopped from the same signed profile in chat. The pending native job has a timeout. For a later date, the household scheduler can send a start reminder to the originating chat. Jarvis can set its own repeating idle window by writing `/opt/jarvis-data/family/image-hours.json` with an IANA timezone and local start and end times, for example `{"timezone":"America/New_York","start":"01:30","end":"05:00"}`. An interval can cross midnight. Setting `enabled` to false suspends that window. The example is illustrative.

Use local generation for family pictures. If a future workflow requires GPUs, arrange a manual start or an idle appointment with the household and use a qualified GPU handoff. CPU image work can run while Strata serves chat.

## Choosing and reproducing a render

Send an ordinary picture straight to `image_generate`. Its default is SDXL with the Lightning LoRA, four Euler steps, CFG 1 and the sgm_uniform scheduler. Quality presets are low (4 steps), medium (12), high (24), xhigh (32) and max (40). Explicit settings override the preset. Use `household_image_controls` for precise requests:

1. Call `action="describe"` to see the recipe controls. Supply `search` to find installed ComfyUI nodes or `node="KSampler"` for the actual input schema and current sampler/scheduler choices. Look up CheckpointLoaderSimple, VAELoader or LoraLoader for installed filenames.
2. Call `action="prepare"` with `settings`, for example `{"quality":"high","steps":18,"cfg":5.5,"seed":"1890345","sampler":"euler","scheduler":"normal","negative":"text overlay","width":768,"height":1024,"batch_size":2}`. Pass the returned `model` verbatim to `image_generate` with the positive prompt and any signed reference. For an idle-window job use the returned `deferredModel`. Native review and Stop work as usual.
3. After completion, call `action="inspect"` for the latest completed job in this chat, or supply its `jobId`. The receipt gives the actual seed, sampling values, output sizes and exact workflow. Reuse that seed for controlled comparisons. Use a decimal string for large seeds.
4. For controls beyond the preset graph, pass the complete ComfyUI API prompt as `settings.workflowJson`. Each node has a `class_type` and `inputs`; links are `["node-id",outputIndex]`. String input values `$prompt` and `$reference` take the native prompt and uploaded drawing. Use `outputNodes` to select which output nodes to deliver, or collect all image outputs. A reference receipt includes a replay workflow with the transient filename replaced. Set sampling, model selection and dimensions inside a custom graph. The outer output format, output node selection and timeout still apply. Local node validation errors are returned to the job.

An explicit edit canvas fits and pads the drawing to the requested size; custom graphs can implement another transform. Dimensions align up to eight pixels. The worker reports actual dimensions. ComfyUI's SDXL encoders process long prompts in successive CLIP chunks.

## Changing a provider or checkpoint

Consult the installed OpenClaw provider contract, the publisher's current model card, input limits, model license, exact revision and SHA-256. Check the installed tool catalog and run one original and one reference edit in isolation before proposing a change. Record the retrieval date, actual reference, resource measurements and a served image receipt. Keep keys and family photographs out of external model research.

The qualified workflow uses ComfyUI v0.47.0 and SDXL Base 1.0. SDXL revision `462165984030d82259a11f4367a4eed129e94a7b`, checkpoint `sd_xl_base_1.0.safetensors`, SHA-256 `31e35c80fc4829d14f90153f4c74cd59c90b779f6afe05a74cd6120b893f7e5b`. Ordinary requests use ByteDance’s four-step Lightning LoRA, revision `c9a24f48e1c025556787b0c58dd67a091ece2e44`, file `sdxl_lightning_4step_lora.safetensors`, SHA-256 `bf56cf2657efb15e465d81402ed481d1e11c4677e4bcce1bc11fe71ad8506b79`. [SDXL model card](https://huggingface.co/stabilityai/stable-diffusion-xl-base-1.0) · [Lightning model card](https://huggingface.co/ByteDance/SDXL-Lightning) · [ComfyUI](https://github.com/Comfy-Org/ComfyUI) · [OpenClaw image tool](https://docs.openclaw.ai/tools/image-generation)
