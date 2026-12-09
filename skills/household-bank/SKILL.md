---
name: household-bank
description: Connect an owner-authorized bank, read balances and transactions, and reconcile household bills using posted bank activity.
---

Use `household_bank` for the signed speaker in the current chat. Choose the exact account returned by `accounts`. A named joint owner can read that account. Bank access is read-only. For a new link use `connect` with the bank name, then direct the owner to **Connections → Connect bank**. The approved owner completes Plaid sign-in and chooses which accounts to share. The app saves both application credentials and connection tokens in Bitwarden.

When checking a bill, use `accounts` to find the intended connection and masked account, then `transactions` with those IDs and an inclusive date range. Positive amounts are money out. Compare the posted date, currency, amount, and merchant with the bill and any receipt. A pending charge, empty history, or an uncertain merchant match leaves the payment unverified. An initial or partial sync may have limited history. When useful, page the same date range with `refresh: false`.

The household bills ledger is at `/opt/jarvis-data/household-bills/ledger.sqlite`. Keep a bank match linked to the existing bill, using the connection ID, account ID, transaction ID, and match details as evidence. A separate writable evidence table keyed by bill and transaction works if the ledger has no suitable place yet. You may choose a different structure if it better fits the household. Keep uncertain or partial matches as suggestions. When the owner asks to reconcile, record clear posted matches without creating duplicate bills or altering the original photo.
