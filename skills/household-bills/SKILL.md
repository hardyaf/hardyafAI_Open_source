---
name: household-bills
description: File household bill photos, track paid or unpaid status and labels, and arrange due-date reminders on the household calendar. Develop intake support as useful.
metadata: {"openclaw":{"emoji":"📬"}}
---

# Household bills

The owner wants to upload bills and say either “I paid this” or “this needs paying.” Read the image, record the bill and useful labels, and carry out the requested filing or household Calendar reminder. An explicit paid/unpaid statement is enough instruction to record that status; no second confirmation or payment receipt is required. Uploading, OCR and filing alone do not establish payment. Paying bills is outside this use case.

You own the implementation. Compose the existing image/document/OCR, file, execution and connected Calendar capabilities. Build, remix or discard helpers and evolve the data model when useful. This guide describes the intended outcome; it does not impose a script sequence, parser, registration step, formal goal or review form. Complete the requested work rather than stopping because a dedicated bill tool has not been built.

Use the same household bill register for every signed speaker in either chat. A bank lookup uses that speaker’s entitled account, and a calendar reminder uses the selected calendar’s effective write permission. The current bill register is `/opt/jarvis-data/household-bills/ledger.sqlite` in the persistent workshop on the large drive. You have full read/write access, including schema changes and saved history. Use the [ledger reference](references/ledger.md) when learning or changing its structure; [schema.sql](references/schema.sql) describes its starting shape. The register tracks bills/payment status and links source artifacts or existing receipt-capture IDs. The app receipt ledger’s `filed` state is a filing result, separate from payment status. Update the same bill when a later photo or correction belongs to it.

Capture the payee, bill/reference number, relevant dates, amount/currency, payment status, labels and useful notes when known. Missing details can remain unknown while useful work is saved. Ask only for information that changes the requested result. Retain readable source photos, OCR and useful earlier versions. Keep uploaded source bytes intact and save edited copies as linked revisions. Preserve the owner’s wording and amounts when making corrections.

For a bill needing payment, arrange the household Calendar reminder unless the owner asks only to file it. Use the current saved reminder preference or a preference already known in the conversation. You may change the global default as useful, as well as individual reminders, without a separate approval step. Mention changes that affect future reminders. Resolve the intended calendar and connected account from current permissions; reuse known valid IDs. Google Calendar event reminders are available independently of Jarvis’s disabled native scheduler. Calendar alerts belong to the authenticated Google user, so choose the connection that should receive the alert rather than assuming a bot account’s alert will notify the owner. See the ledger reference for current tool details.

Keep the bill’s reminder aligned with later due-date or paid-status changes, reusing its linked event. Save provider-confirmed connection/calendar/event and operation IDs. A saved bill and a completed Calendar effect are separate outcomes: keep successful filing if Calendar work fails, and leave enough information to finish it later. Inspect an uncertain external effect before repeating it. Report the actual saved status and reminder outcome; creating an event is not proof that a phone notification arrived.
