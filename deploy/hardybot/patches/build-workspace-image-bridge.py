"""HH-IMGVIEW-001. Run with the unmodified 2026.12.1 module and a new output path."""
import sys
from pathlib import Path
import hashlib
if len(sys.argv)!=3:raise SystemExit('Expected original module and output file')
filename='code-mode-Z3U_ezX1.mjs'
src=Path(sys.argv[1]).read_bytes()
assert hashlib.sha256(src).hexdigest()=='59e517443138e1a6b37ce53f436a94cf822109e0eaa22587e8a89d9256236c8b'
s=src.decode()
def patch(a,b):
    global s
    assert s.count(a)==1,a
    s=s.replace(a,b)
patch('e.onRuntime?.(r);const i={started:false,catalogCalls:0}', 'hardyCaptureReads(r);e.onRuntime?.(r);const i={started:false,catalogCalls:0}')
patch('formatToolSearchControlResult(i,n,{terminalBatchStatus:i.status})','formatToolSearchControlResult(i,n,{terminalBatchStatus:i.status,images:hardyTakeReadImages(n,i.status,r)})')
out='// HH-IMGVIEW-001. Only the authorized native read can supply image blocks.\n// Keep the JSON value unchanged. The native runtime owns pending results across exec/wait.\nimport {d as hardyImageChars} from "./tool-search-DitqYwlf.mjs";\nimport {t as hardyImageBytes} from "./tool-images-yMKZ4dxP.mjs";\nconst hardyPending = new WeakMap();\nfunction hardyCaptureReads(runtime) {\n  const call = runtime.callEntry.bind(runtime);\n  const images = [];\n  let sequence = 0;\n  hardyPending.set(runtime, images);\n  runtime.callEntry = async (...args) => {\n    const order = sequence++;\n    const response = await call(...args);\n    const {tool, result} = response;\n    if (tool?.source !== "openclaw" || tool.name !== "read" || result?.details?.kind !== "image" ||\n        result.isError || args[2]?.signal?.aborted) return response;\n    const blocks = result.content.filter(block => block?.type === "image");\n    if (!blocks.length) throw new Error("Read returned no viewable image after processing.");\n    for (const block of blocks) {\n      if (!block.mimeType?.startsWith("image/") || typeof block.data !== "string" || !block.data.length)\n        throw new Error("Read did not return a usable image.");\n      if (Buffer.byteLength(block.data,"base64") > hardyImageBytes)\n        throw new Error("Image exceeds OpenClaw\'s image input byte limit after resizing.");\n    }\n    if (runtime.resultBudget && (images.length + blocks.length) * hardyImageChars > runtime.resultBudget.maxContextChars)\n      throw new Error("Images exceed the tool result context budget. Read fewer images per call.");\n    for (const block of blocks) images.push({order, block});\n    return response;\n  };\n}\nfunction hardyTakeReadImages(runtime, status, signal) {\n  const queue = hardyPending.get(runtime);\n  if (!queue?.length || (status === "waiting" && !signal?.aborted)) return [];\n  const images = queue.splice(0);\n  if (status !== "completed" || signal?.aborted) return [];\n  return images.sort((a,b) => a.order-b.order).map(item => item.block);\n}\n'+'\n'+s
if hashlib.sha256(out.encode()).hexdigest()!='0be36a6991004b28e4a8495986cf2816bf4b2edf125e542201da70479ba6e0e6':raise ValueError('Unexpected module')
with Path(sys.argv[2]).open('xb') as target:target.write(out.encode())
print(hashlib.sha256(out.encode()).hexdigest())
