# One household Jarvis

## Signed app and web instruction contract

For current family turns the signed device identifies the speaker in either chat audience. The speaker’s SOUL.md selects the canonical household knowledge page using a line such as `[Member wiki](jarvis-notes/theodore.md)`. The provider hook reads the current page from the configured shared wiki and includes its actual body and hash in the same request record as the four guidance files. Missing or oversized pages use the direct file-reading instructions in CORE.md. Shared behavioral edits belong in `/opt/jarvis-data/family/CORE.md`. A workshop `/workspace/SOUL.md` edit does not change signed turn guidance. Personal memory for an authenticated family turn is available in both audiences. Jarvis applies the sharing instructions before responding.

The update changes the Hardy Home contribution to the original 0.19.0 prompt. The service authenticates the author. At each signed family inference Hardy Home appends one identifier, `{"speakerId":"alex"}` for Alex, followed by the nonempty contents of `CORE.md`, `SHARING.md`, and that member’s `SOUL.md` and `USER.md`, in that order. These files are editable inside `/opt/jarvis-data/family`, with personal files under `members/<member-id>/`. The two repository defaults are `config/family-CORE.md` and `config/family-SHARING.md`.

Household behavior and account-selection instructions belong in Markdown. OpenClaw builds its own native system text and runtime messages. The Hardy hook preserves them. The user’s messages, attachments, conversation history, available tool schemas and actual tool results travel through their normal channels. Jarvis can request the clock, audience, task state and attachment references through `household_task_context`. Authentication, account grants and tool enforcement stay in the service. Ordinary startup makes no model request. Earlier token counts describe the original prompts.

**Owner decision • December 6, 2026.** This is the governing architecture for new household work. It supersedes earlier requirements for one agent, workspace, skill set or memory boundary per person. Release candidate 0.19.0 implements the common agent on the signed app and web path. Version 0.18.0 retains the earlier bindings until the operator promotes the candidate. The [implementation plan](household-assistant-implementation-plan.md) describes the migration.

## What happens on a turn

Hardy Home for Android and the web authenticate the device. The service binds the household, speaker, conversation and audience internally. Only the verified speaker ID is added as automatic model-facing metadata. Family ID identifies the household. The member ID selects the speaker's Markdown preferences. An existing signed enrollment can supply both meanings without a new client-editable identity field.

One OpenClaw household agent runs the core Jarvis instructions with local Ollama inference. Jarvis reads the relevant member's notes for voice, preferences and relationships, and can consult any other member's space when it helps. The same person receives their personalization in a private chat or a family chat. In a conversation with multiple speakers the current author selects the notes, including on follow-ups. Keep conversations, histories, delivery and attribution distinct. Concurrent turns must never overwrite a shared active persona file. Optional task workers serve the household agent.

## How 0.19.0 handles existing data

A new chat gets a distinct session key on Main. SQLite retains the author and originating device of each submission. An idle existing app chat moves to Main on its next signed message. The app keeps the conversation ID, joins the old and new native histories, and supplies recent prior messages for continuity. Active work and pending replies retain their original binding while they settle. Existing enrollment IDs and scheduled origins stay resolvable.

Speaker notes enter the outgoing Ollama request from the current signed turn. The common session prompt stays stable. The native plugin needs its model-request hook enabled in the protected configuration. The installer seeds missing member notes from their existing workspaces and preserves subsequent Jarvis edits. The shared library keeps each existing method and records differing imported guidance in its references directory. The [source review procedure](family-source-review.md) gives the workshop and owner commands for proposal branches.

## What Jarvis owns

| Part of the drawing | Required behavior |
| --- | --- |
| Allocated Linux space | Jarvis controls the entire environment assigned to it, including its files, installed packages, working services, durable storage and allocated compute. Capacity the operator reserves for other projects sits outside this space. The physical host can implement this boundary with a partition, VM or persistent container. |
| Four member spaces | Each holds editable personalization Markdown, such as preferences and optional additions to the core SOUL. Jarvis can read and maintain all four. Identity and personal preferences travel with the author of a request. |
| Workshop and helpers | From any family turn Jarvis can download packages, use Python, C, JavaScript or other tools, build and test a website, inspect SQL/OCR/Uplift helper code, run selected parts, edit it and keep a useful method. A new task need not have a prewritten skill, approved package list or dedicated API. |
| Skills | One writable household skill library is the source of every learned method. Jarvis may create, revise and reuse a skill in ordinary work. Member-specific variations are notes or references keyed to the member. Every member can benefit from a skill learned with someone else. Jarvis records and honors explicit instructions to keep a skill or detail from a given audience. |
| Memory and wiki | Native Markdown, the family wiki and SQL data are within Jarvis's reach across people and conversations. Keep the source of each fact, preference, record and correction identifiable. Native search indexes can be rebuilt from their sources. Shared reasoning does not require loading every file into every turn. |
| Family calendar | Jarvis can read and manage the family schedule for the household. Keep local calendar knowledge and references available to Jarvis. For a connected calendar, the bound provider owns event state and the connector handles authorized reads and writes. Preserve the intended calendar, account and invitees. |
| Original uploads | Keep one logical originals store on the machine. Capture the exact bytes of each accepted upload before OCR, conversion, transcription or model handling. Record a stable reference, digest and upload provenance so Jarvis can reopen it later. Edits and outputs are new versions linked to the original. An unsuccessful model turn or a retry must preserve the source. Domain records can reference these bytes. |
| Secrets and external effects | Keep Bitwarden, OAuth credentials and account operations behind the protected connector. Jarvis receives account or resource references and operation results. The speaker, selected account and actual provider grant determine an external action. |
| Source review | Jarvis can read its source, edit a development copy, test it and push a proposed change to an owner-reviewable Git branch or review ref. The owner controls acceptance and production promotion. The ability to submit a proposal must end in something the owner can retrieve and review. |

## Sharing and audience

Internal access spans the household. A conversation audience describes who receives an answer or can open its transcript in the app. Jarvis can consult a person's notes, use a shared method and answer another person without publishing the underlying file or a private transcript. An explicit “keep this between us” is a durable instruction for Jarvis about what it may disclose and to whom. Preserve the instruction when saving knowledge, editing a shared skill, answering in another chat or publishing to a shared display. User preferences and sharing directions do not belong in duplicated skill trees.

One example is the morning calendar. One person asks Jarvis to learn a brief agenda format. A second person can ask for the same routine with more detail. Both use one calendar skill, the same family calendar and their own presentation preferences. Jarvis can improve the routine once for everyone and keep an explicitly personal note out of the shared answer.

Acceptance uses signed family turns, native execution identity and independent readback. The [app acceptance plan](household-app-acceptance.md) covers speaker changes, cross-person work, originals, the credential boundary and source review.
