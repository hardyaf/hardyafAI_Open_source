# Model/runtime issues observed during household acceptance
> **Historical record — model baseline retired 2026-12-17 (HH-MODEL-RETIRE-001).** Every chat profile now runs `strata/qwen4-35b-a3b-256k`; `ollama/gpt-oss:20b` is removed from all profiles. References below to Ollama chat models describe the retired baseline and are preserved as the dated record; see [operations](operations.md) for current configuration.

Updated November 5, 2026. Measured results and limits are separate from deployment and component correctness. [Current status](current-status.md) owns current release/model/check totals.

## Reliability follow-through

The [current status](current-status.md) and [implementation record](household-reliability-implementation.md) record separate component and live evidence. Exact ordinary and formal goal restart, physical transcript trimming and native summary compaction cases passed. One earlier summary run recovered the task and saved its dated write but stopped before goal completion. A later independent run finished the goal. Earlier failures are still retained.

The final analysis case **failed**. The sandbox published a real PNG and JSON with total 100 and mean 25. The parent failed to verify and return them. Both exact native completion forms pass component checks on the deployed source. A fresh end-to-end run remains open. Earlier attempts exposed attachment-policy, tool-filtering and exact parent wake issues. The working single-model fit does not establish mixed workload capacity.

## Current local comparison

Stock OpenClaw 2026.9.8 and Node 24.21.0 are unchanged. Official **Ollama 0.32.15** replaced 0.32.13 with the existing protected environment, loopback bind, persistent model volume and GPU allocation retained. The stopped former container/image remains rollback material. Main is now **Qwen3.8 27B Q4_K_M at 32K** for pre-production use after the measured foundation cases passed. The GPT-OSS default and other profiles remain unchanged, with no added fallback. No hosted inference was used.

**Qwen3.8 27B Q4_K_M** is installed and was tested at the same 32K context. One workload occupied 18,912 MiB of GPU memory and the provider reported the loaded model fully in VRAM. This supports single-model fit, not simultaneous 8B embeddings, four users or combined workload acceptance. See the [official model listing](https://ollama.com/library/qwen3.8:27b-q4_K_M), [model card](https://huggingface.co/Qwen/Qwen3.8-27B) and [provider release](https://github.com/ollama/ollama/releases/tag/v0.32.15).

The matched comparison and targeted memory-repair rerun establish:

- Qwen completed the parent/child goal with a successful native completion acknowledgment and settled parent/child state. It also preserved exact quoted shopping-list text and completed real local card OCR plus a later ordinary correction.
- Qwen's earlier private-memory case saved a confirmed initial fact/topic/daily journal and declined to invent an unknown age, but failed later journal recuration. Investigation found a native-generated Related-section attribution bug plus a missed disclosed rebuild. The fresh case passed after narrow mechanical-section handling and exact current-human replacement-source reuse through remember; the failed attempt remains retained.
- GPT passed ordinary list delivery but failed card and memory delivery. In the final card attempt it saved an empty/source-only record and claimed OCR had produced no text, despite available extraction. Its memory attempt saved a candidate while claiming a recorded fact. Those claims are unsupported, not accepted success.
- Earlier attempts showed schema/navigation errors, incomplete outcome plans, fabricated or wrong evidence handles, skipped contracts, incorrect scope choices and final prose after denied calls. Receipts and current business/native state remain authoritative. Deterministic guards cannot prove every model interpretation or prevent every unsupported sentence.

The guarded switch promotes only Main after the fresh memory pass; this is a pre-production choice based on the measured improvement, not full household certification. Old Qwen2.5:7b failures say nothing about Qwen3.8's measured capability; the former produced 48 invalid native envelopes in 169 frames and no business effects.

## Application defects corrected in 0.6

The simplification removed routine goal/progress ceremony, duplicate IDs/field objects and model-maintained receipt association. It also corrected actual native goal acknowledgment parsing (transport status versus nested goal state), narrowly scoped completed-source response-loss recovery, trusted deferred completion dispatch, and terminal successor-run reconciliation. Earlier native goal completion that appeared to pass despite an unknown acknowledgment remains a partial attempt in retained evidence; it is not relabeled clean.

Current completion requires owner receipts/business state and actual native completion, with pending children and unsupported evidence unable to report success. Outcome drafts can be corrected without deleting history or changing established human/owner requirements. Read tools cannot become fictitious committed-effect outcomes.

Memory writes now enforce the authenticated source audience before content reaches any source/wiki mutation. A private request cannot publish to household memory merely because the user may read both scopes. Card observations can bind unambiguously to their authorized extraction; validated observations can supply field proposals without repeating a second object. These changes reduce bookkeeping while keeping provenance and later-human correction boundaries.

See the [implementation record](bookkeeping-simplification-implementation.md) for ownership and exact behavior. Passing the 411-test component campaign does not close remaining natural-language cases.

## Native continuation boundary

The installed native finalizer refuses a revision rewind after potential deterministic effects. Preserve that safeguard. Unfinished-plan continuation is armed by the actual native progress tool's current-run callback; an external progress projection alone does not arm it. Do not add a self-prompt queue, forge a callback or hide effects from the classifier.

The clean Qwen parent/child yield/wakeup demonstrates one consecutive-prompt path. The affected clarification/restart and forced compaction cases now have recorded passes. Queued restart and broader recovery remain open. A durable question waits for a human; loaded contracts or plan metadata never grant authority or change an audience.

## Historical parser evidence and uncertainty

On the prior provider baseline, inspected logs showed two HTTP500 tool-argument parser failures with reasoning prose mixed into JSON. Other redacted errors did not retain enough detail to establish the same cause. Upstream [reasoning-argument](https://github.com/ollama/ollama/issues/12203) and [GPT-OSS parser](https://github.com/ollama/ollama/issues/17638) reports corroborate a failure class, not a unique diagnosis for every attempt. Historical open parser changes were not release evidence at the time of the original audit; the supported 0.32.15 upgrade is the actual applied provider change.

Model metadata advertises a 2,048 output limit, but failed request parameters were not captured. Successful inspected outputs exceeded that value and ended normally. An advertised limit is not proof that truncation caused the failures. Never execute guessed/repaired arguments or replay committed effects to improve a benchmark result.

Next work should focus on model adherence, broader conversation/restart and combined resource behavior, then finish the existing consolidated campaign. Provider upgrade, a larger model or simpler tools alone cannot certify the household vision. Failed traces, partial effects and exact cancellation evidence remain retained.
