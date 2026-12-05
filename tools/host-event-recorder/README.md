# Codebook host event recorder

Development-only VS Code / Cursor extension. Records editor host's tab-group events (public APIs only) into one JSONL trace per take, so Codebook's workspace test harness can replay order real host used.

Not part of `extension/`, its build graph or Codebook VSIX; `extension/scripts/check-package.mjs` refuses VSIX containing it.

## Package

From this folder, with repository's pinned vsce:

```sh
node ../../extension/node_modules/@vscode/vsce/vsce package --no-dependencies
```

## Install

Install resulting `.vsix` into QA profiles only (never your daily profile).

## Take procedure

1. Open target repository as workspace folder.
2. Run `Codebook Dev: Start Host Event Recording` and type sequence name (e.g. `arrange-restore`).
3. Before each step of sequence, run `Codebook Dev: Mark Host Event Recording` and type step's label (e.g. `open-study`, `arrange`). Mark is written as `mark` event followed by snapshot, and replay cuts take into windows between marks. Perform step in editor. Reload Window is fine: recorder resumes that workspace's open take (mark is kept in workspace's own state, so another folder never resumes it), ends last line that crash cut off (complete line gets its newline, incomplete one is removed), writes `reload` event naming unrecorded interval, then fresh snapshot. Sequence names and mark labels may hold letters, digits, `.`, `_`, `-` and space, up to 64 characters.
4. Run `Codebook Dev: Stop Host Event Recording`. It waits for pending layout reads and writes final `tabGroups` and `editorLayout` snapshot.

## Where takes land

`<workspace folder>/.codebook-host-traces/<sequence>-<host>-<version>-<timestamp>.jsonl`. Folder is private output; never commit take as recorded. It is git-ignored only in Codebook itself, so recorder writes `.gitignore` containing `*` into folder when it starts take (never overwrites existing `.gitignore`). Failing write shows as error message and take stays open.

Before trace enters repository, run it through `node extension/scripts/sanitizeHostTrace.mjs <take.jsonl> <out.jsonl> --repository <path>`. Script re-applies sanitizer (file URIs inside repository become repository-relative paths, `codebook-source:` document keeps its file name, every other absolute URI is left out, labels of tabs outside repository and of tabs without resource of kind `unknown` or `terminal` become their input kind, and each event keeps only fields its kind defines) and refuses trace still holding absolute path (POSIX, Windows, UNC, `~`, percent-encoded, also as object key), home folder or user name (whole words, any letter case; `lume` always). Committed fixtures are those sanitized copies.

## Trace format

One format, written by `traceFormat.js` and read by replay parser `extension/src/tests/utils/hostTraceReplay.ts` (the contract). Header names `formatVersion`, `host`, `hostVersion` (product version from `product.json`, because `vscode.version` is only VS Code API version, kept as `hostApiVersion`), `os`, `sequence`, `codebookVersion`, `recorderVersion` and `startedAt`. Tab and group events name group by its index in tab-group list; `uri` is repository-relative string. Full `tabGroups` snapshot with its `activeGroupIndex` follows every event.