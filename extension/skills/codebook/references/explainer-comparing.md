# Codebook: compare and measure

Read this after Codebook's `SKILL.md`; its rules for this kind of request hold here too.

Read `references/explainer-patterns.md` first: how to choose, the slot in the page, the fields every record has (`id`, `kind`, `title`, `point`) and how to cite a line hold here too.
The page's field needs `"version": 3`: `"explainers": { "version": 3, "records": [ … ] }`. The page's other figures may stand in the same list.

| The question | `kind` |
| --- | --- |
| One place changed: how was it before, and how is it now? | `before-after-toggle` |
| A change in several places: what was done, and why? | `literate-diff` |
| Several things do the same job: what does each have, and which one fits? | `comparison-matrix` |
| Where does most of the code stand? | `treemap` |

Codebook works out what the source tells: the lines that changed, what a file does not hold, every count. You choose, and say it in words. Write no line count and no share: Codebook counts them and prints them.

## An earlier version

`before-after-toggle` and `literate-diff` compare the indexed file with the same file at an earlier commit. Codebook reads that text from Git itself, so you never write or quote old code as an example of how it “was”.

- `commit` is the hash of the commit **before** the change, 7 digits or more. For a change made by commit `X` that is its parent: `git rev-parse X~1`. Find `X` with `git log --oneline -- PATH`, or with `git log -S "a piece of the code" -- PATH`. For a release it is `git rev-list -n 1 TAG`.
- Then read `git diff COMMIT -- PATH` with the line numbers of both sides. The figure compares with the file as it is **now**, so later changes of the file are in that difference, too.
- `oldPath` is only for a file that was renamed: its path at that commit. The new path did not stand there then, the old one is gone today, and lines of the file are still the same. Code that went from one file to another is no renamed file: a `literate-diff` tells it as `"removed"` here and `"added"` there.
- White space at the end of a line is no change. A line is hidden when it repeats a value that the other version, or another file of the figure, hides, because it can be a secret; cite another one.
- Without the history (no Git, a commit that a shallow or a partial clone lacks) there is no such figure. Then explain the code as it is.

The examples below are from an invented project. Never copy their paths, lines, hashes or words.

## before-after-toggle

One piece of code in one place. The reader switches between the two versions; unchanged lines stay where they are.

- `commit`, and `oldPath` where it applies.
- `code`: `path`, `line` and `endLine` of the piece as it is now, at most 40 lines. Take the whole function or block, with lines that did not change around those that did. Codebook finds the earlier lines that belong to it. A file that is new since `commit` has no before; explain it with `numbered-callouts`.
- `before`, `after`: what the code does in each version, one sentence each, at most 200 characters.
- `inferred`, where it applies: the reason, when neither version shows it.

```json
{ "id": "one-query", "kind": "before-after-toggle", "title": "How a list of orders gets the names",
  "point": "One query with a join replaced one query for each order.",
  "commit": "3f2a91c", "code": { "path": "src/orders.ts", "line": 8, "endLine": 14 },
  "before": "Every order asks for its customer: eleven queries for ten orders.",
  "after": "The database joins both tables: one query, whatever the number of orders." }
```

## literate-diff

A change told in the order that explains it, not in the order of the files. Each part has its reason, the lines it speaks of with `+` and `−`, and the unchanged lines around them folded.

- `commit`: one for the whole figure.
- `parts`: 2 to 8, in the order to read them, each with
  - `title` (at most 80 characters) and `text`, why this was done or what it changes for the caller, at most 200 characters;
  - `change`: `"added"` for lines that are new, `"removed"` for lines that are gone, `"same"` for a line that stays and matters to the change;
  - `path`, `line` and `has`. For `"added"` and `"same"` they cite the file as it is now, for `"removed"` the file at `commit`, with its line numbers there. All lines of a file that is new since then are `"added"`. A file that is gone is told as `"removed"` by the path it had;
  - `endLine`, only to choose some lines of a long change. Without it the part shows all lines that changed together at that place, at most 40. With `"same"`, all lines up to it have to be the same;
  - `oldPath` and `inferred`, where they apply.
- Lines that replaced others are shown with them, unless another part shows those.
- Codebook refuses a part whose line did not change the way you say, and names the lines that did. It lists what else changed in these files, so leave out what does not matter.

```json
{ "id": "start-together", "kind": "literate-diff", "title": "Three counts start together",
  "point": "The page waits for the slowest count instead of for all three in a row.",
  "commit": "3f2a91c",
  "parts": [
    { "title": "What was slow", "text": "Each await let the next count begin only when the one before had ended.",
      "change": "removed", "path": "src/counts.ts", "line": 5, "has": "await countOrders()" },
    { "title": "All three begin at once", "text": "None of them needs the result of another.",
      "change": "added", "path": "src/counts.ts", "line": 5, "has": "await Promise.all([" },
    { "title": "The caller sees no difference", "text": "The function still answers with the same three numbers.",
      "change": "same", "path": "src/counts.ts", "line": 10, "has": "return { orders, customers, open }" }] }
```

## comparison-matrix

Things that do the same job, side by side, one property a row. The reader presses a value to keep the things that share it, or two names to see only those two.

- `things`: 2 to 6, each `id`, `label` (at most 24 characters) and a cited line that shows it (its class, its function). `endLine`, where its file holds other things as well: the last line of this one.
- `rows`: 2 to 10, the property that decides most first. Each has `property` (at most 60 characters) and `cells`, one for every thing. A cell has `thing` (its id), `value` (a fact in a few words, at most 60 characters) and its proof, one of
  - `path`, `line`, `has`: the line that shows the value, with `inferred` where the value goes beyond it;
  - `absent`: a piece of code the thing would need for it and does not hold, at most 24 characters, such as `"expires"`. Codebook looks for it in the thing's file, or from its `line` to its `endLine`, however the code is wrapped and quoted, and refuses the cell when it is there. Without `value` the cell reads “Not found”. With one, the value goes beyond what is missing, so Codebook labels it as reasoning and names the piece;
  - `inferred` alone: a value that no line shows, such as what a library does. Codebook labels it as reasoning.
- Write the same value in the same words, or the reader cannot narrow the table by it.
- Put into `point` which one to take when, not that they differ.

```json
{ "id": "stores", "kind": "comparison-matrix", "title": "Where a session can be kept",
  "point": "Only the database keeps sessions over a restart and for several servers.",
  "things": [
    { "id": "memory", "label": "MemoryStore", "path": "src/memory-store.ts", "line": 3, "has": "class MemoryStore" },
    { "id": "file", "label": "FileStore", "path": "src/file-store.ts", "line": 6, "has": "class FileStore" },
    { "id": "database", "label": "DatabaseStore", "path": "src/database-store.ts", "line": 9, "has": "class DatabaseStore" }],
  "rows": [
    { "property": "After a restart", "cells": [
      { "thing": "memory", "value": "gone", "path": "src/memory-store.ts", "line": 4, "has": "new Map()" },
      { "thing": "file", "value": "kept", "path": "src/file-store.ts", "line": 12, "has": "writeFile(" },
      { "thing": "database", "value": "kept", "path": "src/database-store.ts", "line": 15, "has": "insert(sessions)" }] },
    { "property": "Several servers", "cells": [
      { "thing": "memory", "value": "no", "inferred": "each process has its own Map" },
      { "thing": "file", "value": "no", "absent": "lock" },
      { "thing": "database", "value": "yes", "path": "src/database-store.ts", "line": 15, "has": "insert(sessions)" }] }] }
```

## treemap

A map of a folder: each file and folder is as large as its share. The reader opens a folder and goes back. The list below the map names every part with its size.

- `root`: a folder of the project, or `"."` for all of it. `measure`: `"lines"` or `"files"`.
- `depth`: 1, 2 or 3, how many levels of folders the reader sees, the root's own content being the first.
- `parts`: 1 to 6, the folders or files whose size says something, the most important first. Each has `part` (its path), `text` (what it does, at most 200 characters), a cited line in it that shows this (`path`, `line`, `has`), and `inferred` where it applies.
- `leaveOut`, only where files that nobody writes would fill the map (a lock file, generated code): up to 8 paths. The figure names them.
- Only files of the source index are measured. `point` says what the sizes mean for a reader, such as where to begin.

```json
{ "id": "sizes", "kind": "treemap", "title": "Where the code of the shop stands",
  "point": "Read src/checkout first: most of the rules stand there, and the pages only call them.",
  "root": "src", "measure": "lines", "depth": 2,
  "parts": [
    { "part": "src/checkout", "text": "Prices, discounts and the order of the payment steps.", "path": "src/checkout/steps.ts", "line": 4, "has": "export const steps" },
    { "part": "src/pages", "text": "One file for each address.", "path": "src/pages/profile.tsx", "line": 7, "has": "export default function Profile" }] }
```

## Before you publish

- Operate the staged page: switch the versions, unfold a part, press a value and two names, open a folder.
- Does each sentence hold for the version it speaks of? A reader must not take what is gone for the code of today.
- On an update, compare again: the indexed file has changed, and with it the difference from the same commit. When the change is no longer worth telling, remove the figure.
