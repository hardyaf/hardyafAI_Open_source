# Bills register

The database is `/opt/jarvis-data/household-bills/ledger.sqlite`. It lives on the persistent large-drive `/opt` mount, independently of an individual scratch workspace. Standard Python `sqlite3` is available. Choose your own helpers, queries and layout; the schema is a starting point you can change. SQLite foreign keys apply per connection; enable them when relying on linked-row cascades.

`bills` holds one bill and its current payment status. Initial status names are `unknown`, `needs_payment` and `paid`; they are conventions, not a database whitelist. Amounts use integer minor units (`123.45 USD` → `12345`); unknown amounts remain NULL. Date-only bill/due/paid dates can stay `YYYY-MM-DD`; retain known time-zone information for timestamps. `paid_date` records the owner’s stated payment date, independently of `updated_at`. Set `updated_at` when editing a row.

`bill_sources` links photos, source/extraction artifact IDs, working paths and OCR. `receipt_capture_id` can link an existing app receipt without creating another expense. `bill_labels` supports tags. `bill_reminders` stores the intended reminder time and the actual connected Calendar effect identifiers and outcome. `bill_revisions` can hold useful earlier snapshots. All tables and working files, including history, are writable; there are no approval or immutable-record triggers.

`preferences` contains editable JSON values. Jarvis can change the global reminder default directly, including preferences originally supplied by the owner; `origin` describes where a value came from and does not lock it. Read preferences when needed or reuse a preference already known. Reminder timing is expressed in the household time zone, initially America/New_York. A requested reminder in the past calls for a sensible current reminder or clarification, rather than pretending an earlier alert was scheduled.

The existing tool family is `household_calendar_*`. Calendar provider calls use an explicit `connectionId` and optional `calendarId` (the provider default is `primary`). Creating/updating an event supports `reminders`, such as `["popup:3d"]` or `["popup:0m"]`; offsets are before the event start. A timed event at 9 a.m. on the due date with `popup:3d` targets 9 a.m. three days earlier. Native cron activation is unnecessary for this route.

Google reminders are user-specific, including on a shared calendar. An event created through a bot connection does not by itself establish an alert for the owner. Select the intended household calendar through the appropriate connected user and report any unresolved destination or notification setup honestly. [Google Calendar reminder semantics](https://developers.google.com/workspace/calendar/api/concepts/reminders).

No payment execution, bank connection or payment-provider integration is provisioned here.
