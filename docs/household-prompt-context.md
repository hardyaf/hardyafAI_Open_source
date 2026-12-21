# What reaches Jarvis on a Hardy Home turn

## Signed app and web instruction contract

For current family turns the signed device identifies the speaker in either chat audience. The speaker’s SOUL.md selects the canonical household knowledge page using a line such as `[Member wiki](jarvis-notes/theodore.md)`. The provider hook reads the current page from the configured shared wiki and includes its actual body and hash in the same request record as the four guidance files. Missing or oversized pages use the direct file-reading instructions in CORE.md. Shared behavioral edits belong in `/opt/jarvis-data/family/CORE.md`. A workshop `/workspace/SOUL.md` edit does not change signed turn guidance. Personal memory for an authenticated family turn is available in both audiences. Jarvis applies the sharing instructions before responding.

The update changes the Hardy Home contribution to the original 0.19.0 prompt. The service authenticates the author. At each signed family inference Hardy Home appends one identifier, `{"speakerId":"alex"}` for Alex, followed by the nonempty contents of `CORE.md`, `SHARING.md`, and that member’s `SOUL.md` and `USER.md`, in that order. These files are editable inside `/opt/jarvis-data/family`, with personal files under `members/<member-id>/`. The two repository defaults are `config/family-CORE.md` and `config/family-SHARING.md`.

Household behavior and account-selection instructions belong in Markdown. OpenClaw builds its own native system text and runtime messages. The Hardy hook preserves them. The user’s messages, attachments, conversation history, available tool schemas and actual tool results travel through their normal channels. Jarvis can request the clock, audience, task state and attachment references through `household_task_context`. Authentication, account grants and tool enforcement stay in the service. Ordinary startup makes no model request. Earlier token counts describe the original prompts.

The [household design](household-jarvis.md) governs the signed app and web path. Version 0.19.0 is deployed on Hardybot. Live verification read the two household files and both speaker files for all four enrolled members. The 0.18.0 examples below describe the earlier profile routes.

## Tracing Hardy Home instructions

The household-control SQLite database records each prepared signed provider turn in `family_prompt_requests`. Look up the submission ID or run ID. Each row records the speaker, model, time, ordered relative file paths, byte lengths and hashes. The exact trimmed Markdown bodies used are retained by hash in `family_prompt_markdown`, including earlier versions after an edit. Blank or absent files contribute no text. The Hardy block hash covers its JSON speaker ID, separators and file bodies. A second hash covers the combined system message at the Hardy hook. A prepared-request record does not establish that inference completed. The existing submission receipt records completion.

```sql
SELECT r.id, r.prepared_at, r.speaker_id, json_extract(f.value,'$.path') AS file, m.body
FROM family_prompt_requests AS r, json_each(r.files_json) AS f
JOIN family_prompt_markdown AS m ON m.sha256 = json_extract(f.value,'$.sha256')
WHERE r.submission_id = :submission_id
ORDER BY r.id, f.key;
```

## Startup and inference

Starting the Gateway or keeping Ollama model weights resident does not submit a chat. An idle service has no opening Markdown token charge. A scheduler job or other actual source can initiate a separate run. The managed configuration disables automatic native workspace context and daily startup context. Active Memory is disabled and the wiki compiled-digest prompt is disabled.

## Signed family turns in 0.19.0

The shared agent's outgoing Ollama system message includes the contents of these four files when present and nonempty. Paths below are inside the persistent Linux workshop.

| Scope | File | Purpose |
| --- | --- | --- |
| Household | `/opt/jarvis-data/family/CORE.md` | Common household instructions |
| Household | `/opt/jarvis-data/family/SHARING.md` | Household disclosure instructions |
| Current speaker | `/opt/jarvis-data/family/members/<member-id>/SOUL.md` | Voice and interaction preferences |
| Current speaker | `/opt/jarvis-data/family/members/<member-id>/USER.md` | Personal preferences and relationships |

The host backs these paths under `execution.workshop.dataRoot/system/opt/jarvis-data/family`. Initial setup imports missing member files from each enrolled member’s existing native workspace and preserves later edits. Each member's existing disclosure instructions remain meaningful. The file reader accepts valid UTF-8 regular files up to 32 KiB each. The native plugin reads the current speaker's files for each ordinary model request in the signed turn, including a later tool round. The native session prompt report is generated before this outgoing modification.

A subsequent speaker in a new private conversation starts with that conversation’s own history. A subsequent speaker in a household conversation sees its prior messages with their own voice and preferences applied to the current request. Resumed legacy conversations can also include recent retained messages. Model residency does not select the speaker or determine which history is used.

## Other context in the original 0.19.0 release

Generated system instructions, the signed request context, time, tool definitions, the human’s message and applicable conversation history use tokens. A skill catalog can contribute names, descriptions and locations. Reading a full skill guide, wiki page, artifact or SQL result is a separate operation that can add its contents on a later inference. Ordinary startup does not include every `SKILL.md`, `AGENTS.md`, `MEMORY.md`, `IDENTITY.md`, dated note, or wiki page.

On the 0.18.0 ordinary private path, Main uses the application’s owner instructions in `services/household-control/src/platform/owner-system-prompt.ts`. The adult private conversation path explicitly reads the configured adult workspace’s `SOUL.md`. These differ from the native workspace bootstrap list.

## Measuring the budget

Use the actual outgoing request and its `options.num_ctx`. Ollama’s `prompt_eval_count` includes the rendered messages and tool schema. Compare the same request with only the file bodies removed to measure Markdown’s marginal cost. The difference includes token boundaries around the removed text. For a repeatable comparison, hold the message, reasoning selection, attached files, audience and conversation history constant. A session’s latest total can include later tool rounds and output tokens.

The Android and browser defaults send Fast for Main. Fast and Middle select the 131,072-token base configuration. An explicit High selects the 262,144-token configuration. The older adult route is configured for 32,768 tokens. Consult the running release and provider options for the particular request.
