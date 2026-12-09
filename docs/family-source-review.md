# Submitting Jarvis source changes

The operator owns the review repository and the application reference. Jarvis sees the reference and a local Unix socket inside the workshop. Git uses the socket to clone the review base and submit commits to `refs/heads/review/<name>`. The receiver enforces this namespace, fast-forward updates, valid objects and descent from the base commit. Accepting a proposal and promoting a release remain separate owner actions.

## Prepare the receiver

Run `python3 tools/family-source-review.py init REVIEW_REPOSITORY APPLICATION_REFERENCE` as the review service account. Use the release's clean application snapshot for the reference. Choose a new repository directory outside every workshop mount. Keep the reference directory and transport script operator-owned. The command records the snapshot as Git branch `base` and prints its commit ID.

Install the supplied user unit `deploy/hardybot/hardy-family-review.service`. Set `REVIEW_TOOL`, `REVIEW_REPOSITORY` and `REVIEW_SOCKET` to absolute paths in the service account's `~/.config/hardy-home/family-review.env`. Place the socket in the operator-owned reference tree already mounted read-only at `/reference`. Give the workshop process access to the socket through its owner or group. Start the user unit and use a disposable proposal to verify the actual workshop-to-owner connection.

## Work inside Jarvis

With the socket at `/reference/family-review/receive.sock` and the script in the application snapshot, run the following once in the persistent workshop.

```sh
url='ext::python3 /reference/application/tools/family-source-review.py transport /reference/family-review/receive.sock %S'
git -c protocol.ext.allow=always clone "$url" /opt/jarvis-data/source-work
cd /opt/jarvis-data/source-work
git switch -c review/calendar-format
```

Edit and test the development copy. Commit the intended files and submit the branch.

```sh
git -c protocol.ext.allow=always push origin HEAD:refs/heads/review/calendar-format
```

From an independent owner checkout, fetch the proposal by its exact ref and inspect the diff before accepting it.

```sh
git fetch "$REVIEW_REPOSITORY" refs/heads/base:refs/remotes/jarvis/base refs/heads/review/calendar-format:refs/remotes/jarvis/review/calendar-format
git diff refs/remotes/jarvis/base...refs/remotes/jarvis/review/calendar-format
```

The existing deployment workflow handles a proposal the owner accepts.
