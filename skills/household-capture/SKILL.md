---
name: household-capture
description: Manage scoped shopping, tasks, waiting items and reference notes using canonical list tools; display current household lists without duplicating calendar or memory ownership.
metadata: {"openclaw":{"emoji":"📝"}}
---

# Lists and notes guidance

Compose household_lists_* tools for shopping, tasks, waiting items and reference notes. The existing list/note owner stores records and revisions; native sessions own execution. Choose categories and wording that preserve the user's meaning. No exact phrase, guide load, goal or prescribed sequence is required.

Stable IDs help resolve follow-ups. Keep due dates in their date field and item text in text, rather than copying rendered labels into titles. Complete, remove or restore the intended record; authorized recoverable removal needs no extra confirmation. Lists and notes default to household read/write, including requests in Private chat. Use personal scope only for an explicitly private request. Use the signed speaker for personal storage. Existing personal files stay private.

For a named list, use a stable listId such as groceries or vacation and omit scope. The first capture makes the signed speaker its owner. The default sharing mode is shared. The owner can set private (owner only) or read-only (others may read) by calling household_lists_capture with listId and sharing. Include sharing with the first capture when the user requests privacy. To change sharing on an existing list, omit items. Use household_lists_read with catalog set to true to find visible lists. Supply the same listId to read, complete, remove or restore its items. Use the named-list tools for named collections. The existing household LISTS.md starts shared. The household owner can also change its sharing with listId household. Existing personal lists retain their original scope.

Calendar events, durable knowledge and scheduled execution have their own existing owners. Compose them when useful rather than making a note pretend to execute later. A brain dump can mix clear actions and ordinary clarification without a formal checklist ceremony. display returns a current household projection; shared publication retains its actual audience permissions. Receipts describe committed changes, and disabled schedules must be reported as disabled.

The owner may edit item wording and saved notes directly through household_memory_files_read/files_write, selecting the lists or notes store. These address the canonical files, including writable history. Exact replacements preserve stable IDs and unrelated entries; domain capture/complete/remove/restore operations remain optional conveniences. This is the same store displayed by the apps, not a separate scratch copy.
