# Android and browser parity

Household control 0.16.0, API contract 0.9.1 and Android 0.7.0-alpha/code 15 close the November 28 client comparison. Deployment and physical installation status are recorded in current-status; this document describes the implementation and acceptance boundaries.

Both clients use the same signed household API, enrolled profile, conversation audience and existing grants. Main's native tools, connected Google access and persistent workshop are unchanged. No new provider scope, task engine, credential store, runtime quota, generation cap or parallel inference configuration is introduced.

## Shared behavior

- Chat is the default. Task, Brain dump and read-only diagnosis remain explicit choices; an accepted send returns the UI to Chat. Diagnosis is offered only in an authorized private owner conversation.
- Main offers Fast 16K, Middle 64K and High 128K in both clients. Each device saves its choice and puts it in the immutable message before admission. All profiles use the existing weights and high reasoning. A new conversation is recommended for a clean comparison; changing an existing conversation may trigger native compaction.
- Sent prompts appear through the existing outbox before admission/history finishes. Admission baselines distinguish repeated identical prompts. A receipt-uncertain replay cannot recreate an echo already matched to native history, and retries keep the original ID/body/context. Display matching never supplies authoritative completion.
- Unsent text and media remain with their device and conversation and survive client recreation. Switching between private and household conversations restores that conversation's draft. Accepted messages and effects remain with the canonical owners. Disconnect clears local private caches. Older unassigned phone media is retained as a new-chat draft; no canonical artifact or conversation audience is rewritten.
- Both clients provide conversation name/tag search, personal folder create/rename/delete, moves and retained conversation removal. Folder placement remains private to the profile. Removal preserves native history, artifacts and effects and uses the existing active-work checks.
- New chat offers title, private/household audience and prompt flavor. Rolodex naming is consistent. Existing lists, knowledge, receipt review, linked questions, approvals and task controls remain available through current permissions.
- Enabled personal profiles have the same Fitbit session start/stop/status actions. Retried uncertain operations retain their identity; delayed status responses cannot undo a newer local action projection. Session state is not proof of successful tracker/cloud sync.
- Protected Connections continue to use the isolated HTTPS service. Provider secrets do not enter ordinary chat/draft/retry storage. Gmail/Calendar read/write consent and vault replacement behavior are unchanged.

## Media and output

The browser now uses sustained microphone recording and the same CPU transcription endpoint as Android. WebM/Opus and MP4/AAC are accepted by the existing signed personal-device media adapter. The decoder uses explicit local formats and the already deployed offline model; no hosted speech recognition is added. Recordings stop on a destination/foreground change and remain recoverable for explicit transcription/discard. Saved Android clip metadata survives controller recreation. A transcript is appended only to its bound draft; Send remains a separate user action.

Browser New receipt and Household finances adapt the existing capture ledger and Android workflow: JPEG photo upload with a stable retry UUID, household OCR/filing, uncertain-summary review and Uplift intake routing. An uncertain upload/review retains the local photo/edits. Transparent imported images are flattened onto white before JPEG encoding. No second ledger, OCR service or provider client is added.

Both transcripts render a supported Markdown subset: headings, emphasis, code, links, lists, quotes and tables. Chat HTML remains text. HTML/SVG outputs render in inert document previews; their scripts/network requests do not run in the app. Full original bytes remain available through Download/Save a copy. Text, JSON/CSV and unsupported binary outputs can be saved; a compatible external viewer remains device-dependent. Android cache file extensions follow the MIME/original filename for viewer compatibility.

The browser also exposes the existing basic service diagnostics. This is not a new GPU dashboard: native system-resource reads remain available to authorized private owner work through their existing tool.

## Reuse and ownership

| Concern | Decision / owner |
| --- | --- |
| Identity, grants, chat metadata and organization | Adapt existing client projections; canonical household database remains authoritative. |
| Execution, model context, goals and cancellation | Reuse native OpenClaw and the existing per-submission metadata/adapter. |
| Delivery and uncertainty | Existing server submission ledger plus device-local outbox; no second queue. |
| Unsent text/files/audio | Existing phone preferences/files and browser IndexedDB; device/conversation-local caches only, cleared on send/discard/disconnect. |
| Receipts, originals, OCR, summaries, Uplift effects | Existing capture/document/artifact/bridge owners. |
| Fitbit sessions | Existing self-scoped controller and effect ledger. |
| Secrets and OAuth | Existing isolated credential service and Bitwarden. |
| Deployment/reference/signing | Existing source promotion, immutable reference and original development signing identity. |

## Acceptance

The candidate was exercised through the production Android Activity/ViewModel/repository on a blank API-36 emulator and through Chrome with the production static asset headers. Synthetic signed APIs verify actual P-256 signatures, immutable request context, delayed admission, repeated identical prompts, exact retry identity, private/shared draft isolation and restart recovery. Android checks cover context forwarding, organization, profile-scoped controls, Markdown and saved native recordings. Browser checks cover the corresponding flows, receipt retries/review/routing, saved voice clips, inert output previews and byte-exact downloads. Existing canonical API/native tests separately verify authority and effects.

Actual browser WebM and emulator AAC recordings were decoded and accepted by the existing local CPU transcriber with network model access disabled. Virtual microphone data establishes integration, not human speech accuracy. Real Google writes, financial filing, Fitbit radio sessions and private content are not used by this campaign. Phone installation and real-device usability remain distinct owner acceptance.

Earlier failed test harness attempts and their corrections are retained in private staging. No business database restore, automatic scheduling activation, hosted inference, native stock package replacement or Git publication is included.
