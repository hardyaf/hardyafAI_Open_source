#!/usr/bin/env python3
"""Deployment projection of managed guides; preserve local and task-created skills."""
from pathlib import Path
import hashlib
import json

def digest(body):
    return hashlib.sha256(body).hexdigest()

def plan(source, workspace, recognized=None):
    source, workspace = Path(source).resolve(), Path(workspace).resolve()
    recognized = recognized or {}
    ledger = workspace / '.hardyai-managed-guidance.json'
    previous = json.loads(ledger.read_text()) if ledger.is_file() and not ledger.is_symlink() else {}
    updates, retained, managed = [], [], dict(previous.get('files', {}))
    for guide in sorted((source / 'skills').glob('*/SKILL.md')):
        for folder in ['skills', '.agents/skills']:
            relative = folder + '/' + guide.parent.name + '/SKILL.md'
            target = workspace / relative
            if not target.is_file():
                continue
            if target.is_symlink() or not target.resolve().is_relative_to(workspace):
                retained.append(relative)
                continue
            before, after = target.read_bytes(), guide.read_bytes()
            old = digest(before)
            accepted = set(recognized.get(guide.parent.name, [])) | {managed.get(relative), digest(after)}
            if old not in accepted:
                retained.append(relative)
                continue
            managed[relative] = digest(after)
            if before != after:
                updates.append({'relative': relative, 'before': before, 'after': after})
    after = (json.dumps({'version': 1, 'files': managed}, sort_keys=True, indent=2) + '\n').encode()
    before = ledger.read_bytes() if ledger.is_file() and not ledger.is_symlink() else None
    if ledger.is_symlink():
        raise RuntimeError('guidance_manifest_symlink')
    if before != after:
        updates.append({'relative': ledger.name, 'before': before, 'after': after})
    return updates, retained

if __name__ == '__main__':
    import argparse
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--source', required=True)
    parser.add_argument('--workspace', required=True)
    parser.add_argument('--recognized-hashes')
    parser.add_argument('--apply', action='store_true')
    args = parser.parse_args()
    recognized = json.loads(Path(args.recognized_hashes).read_text()) if args.recognized_hashes else {}
    updates, retained = plan(args.source, args.workspace, recognized)
    if args.apply:
        for row in updates:
            target = Path(args.workspace) / row['relative']
            if target.exists() and target.read_bytes() != row['before']:
                raise RuntimeError('guidance_changed_during_deployment')
            target.write_bytes(row['after'])
    print(json.dumps({'updated' if args.apply else 'planned': [r['relative'] for r in updates], 'preservedLocal': retained}))
