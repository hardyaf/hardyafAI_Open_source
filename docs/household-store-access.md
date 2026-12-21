# Household store access

Ordinary signed Hardy Home turns use the submitting profile in Private and Household conversations. The conversation selects the reply destination. Scheduled jobs, helpers, diagnostics and brain dumps retain their own execution authority.

| Store | How Jarvis selects it | Who can change it |
| --- | --- | --- |
| Lists and captured notes | Default to the common household Markdown file. A named collection starts shared. Explicit personal scope follows the signed member’s workspace. | Every household profile can edit a shared list. The creator of a named list, or the configured owner of the common list, can make it private, read-only for others, or shared again. |
| Rolodex | The signed speaker can retrieve their own private contacts and accessible household contacts in either chat. New records default to household visibility. | Existing contact-edit grants and record ownership apply. Only the record owner can change visibility. |
| Household bills | All profiles use the same workshop register at `/opt/jarvis-data/household-bills/ledger.sqlite`. | The shared bills skill can update the register. A bank read and a calendar reminder each use their own connection grants. |
| Uploads and OCR | The app’s file and OCR tools resolve the signed speaker’s own or household artifacts. OCR follows the original’s visibility. | Edits create linked revisions. A private original and a private derivative retain their stored visibility even when the owner asks in a Household chat. |
| Uplift and the app receipt ledger | Uplift receives the actor, authorized project codes, review grant and management grant per invocation. Generated report files follow the requested chat. The app receipt ledger retains its own owner-based access. | Existing project, revision, evidence and owner checks apply. |
| Calendar | Choose an entitled connection and calendar from the catalog using its label, aliases, purpose and the speaker’s preferences. | Family can read by default. The owner can enable family writes per calendar, within the provider grant. |
| Gmail | Discover the speaker’s own mailboxes. An omitted ID works when exactly one current binding exists. | Read by default. The owner may explicitly upgrade to manage their inbox, labels, filters and drafts in either chat. Outbound delivery is blocked. |
| Bank | Discover accounts belonging to the speaker or expressly marked with them as a joint owner. | Read-only. Sharing one account on a bank link leaves its siblings independent. |

### Lists

“Add milk to the shopping list” uses the household file in either chat. “Make a packing list just for me” creates a private named list. “Let everyone see my packing list, but only I can change it” selects read-only. A list owner can restore shared editing later. Capture, complete, restore, remove, note search, display and list discovery consult the same named-list policy. The existing common file keeps its path and item IDs. The kitchen display reads as a shared surface and cannot see a private list. Existing personal files keep their prior visibility.

The capture helper stores named collections alongside the household Markdown under `shared/household/named-lists/<listId>/`. Its policy records the creator and sharing mode. The common list continues to use `shared/household/LISTS.md`. Direct Markdown operations check the common list’s policy, including its history. Jarvis’s general household workshop continues to have the file access specified in the household architecture. These are permissions on the app’s supported store operations.

### Catalog and promotion

In the web Connections screen the account owner can save names, a purpose and read/write settings for a calendar, or specify additional owners of an individual bank account. Entering a separate calendar ID adds a target on the same connection. Every call rechecks that exact destination. The catalog stores metadata in the existing household database. The protected credential service continues to own provider tokens and automatic family calendar recovery. Updating aliases does not require OAuth consent.

The domain configuration flag is `requesterStorePolicy` and defaults to true. Setting it to false restores legacy conversation-based connection routing. Mailbox filing requires an explicitly upgraded binding in both routing modes. The catalog and list metadata remain on disk. Rebuild the web assets and include the protected credential service, household control, plugin manifest, capture helper and shared skill changes in the normal owner promotion. Reconcile independently edited live skill text with the new source. Replace the old named-calendar routing table in the shared Google guide with catalog lookups and preserve unrelated methods. Keep personal phrase preferences in the member’s notes.

Production acceptance after promotion should cover a household list created in Private chat and edited by a second member, an owner-only list visibility change, an Oscoda read by name, the speaker’s own mail in either chat, and an explicitly shared bank account. Owner-created aliases and joint-account choices describe the actual destinations. A disconnected family grant needs its own provider recovery independently of this code.
