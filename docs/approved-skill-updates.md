# Owner-approved skill updates

The owner reported that an explicitly approved Google guide update stopped at a validated proposal. The native sandbox mounts its synchronized `skills` directory read-only. Those files are a discovery projection; synchronization can replace them. The stock `skill_workshop` tool is unavailable to this sandboxed app session without native library-authoring authority and its workspace updater only edits Workshop-generated skills. Installing a CLI or disabling the sandbox would not supply the missing authoring source.

## Reuse and ownership

| Responsibility | Decision | Owner |
| --- | --- | --- |
| Skill discovery, precedence, watchers and synchronized view | Reuse | Native OpenClaw |
| Active Main skill files | Adapt the existing agent workspace `skills` directory with one writable bind at `/workspace/agent-skills` | Existing Main workspace |
| Private-owner access and tool execution | Reuse | Current household source, identity, audience and native workshop policy |
| Approval | Explicit owner chat request or affirmative reply approves the described change; unsolicited revisions remain suggestions | Existing conversation and current human source |
| Deployment refresh | Reuse the managed-guide provenance check, preserving locally edited files | Existing deployment helper |
| Protected application source, native runtime and credentials | Existing deployment and credential owners | Protected services |

There is no new skill registry, task queue, approval ledger, credential store or host command runner. Temporary task files remain ordinary workshop files. Native skill sources remain authoritative; `/workspace/skills` is refreshed from them. Model access is to the Main workspace's skill directory, with no writable protected source/configuration or credential mount. Other family and diagnostic profiles retain their current configuration.

## Behavior

Jarvis reads and updates active skills under `/workspace/agent-skills`, including scripts and references. The owner's “update that skill” or “yes, apply it” authorizes the described change directly. A separate confirmation button or registration is unnecessary. Native discovery uses the edited workspace source on following turns and synchronizes its read-only view. Future deployments retain locally edited managed guides instead of overwriting them.

The pending Google proposal from the reported conversation remains private workshop data. Account-specific preferences belong in this private skill layer rather than generic tracked guides. Protected application/runtime improvements continue through writable development copies and deployment.

## Acceptance

705 backend tests passed with the installed SDK and no skips, plus 224 source/import and 23 credential-isolation checks. Actual native write/edit tools changed the canonical source; a synthetic host-path symlink was rejected, and the synchronized view remained read-only. Two real local-model conversations passed: the first applied an explicitly approved skill edit and preserved an unrelated reference, and a fresh conversation read the new marker from the synchronized view. Protected activation and independent verification passed all 38 file updates, four configurations, preserved metadata, full credential isolation and current Gateway attestation. All three services are active, 0.15.1 reports ready/connected, and all 621 prior artifacts remain intact. The actual Main container has the writable authoring source and read-only synchronized view. No active skill file was changed by deployment verification. No provider data was mutated; serving settings and Android are unchanged.
