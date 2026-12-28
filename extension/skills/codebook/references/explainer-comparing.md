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

The examples below are from invented programs. Never copy their paths, lines, hashes or words.

## before-after-toggle
One piece of code in one place. The reader switches between the two versions; unchanged lines stay where they are.

- `commit`, and `oldPath` where it applies.
- `code`: `path`, `line` and `endLine` of the piece as it is now, at most 200 lines. Take the whole function or block, with lines that did not change around those that did. Codebook finds the earlier lines that belong to it. A file that is new since `commit` has no before; explain it with `numbered-callouts`.
- `before`, `after`: what each version means for those who use it, not which words were exchanged.
- `inferred`, where it applies: the reason, when neither version shows it.

```json
{ "id": "count-lines", "kind": "before-after-toggle", "title": "Why the count works for a log of any size",
  "point": "Only one line is in memory at a time, where the whole file was before.",
  "commit": "8c04d7e", "code": { "path": "count.go", "line": 10, "endLine": 25 },
  "before": "The whole log was loaded first, so a log larger than the memory ended the program.",
  "after": "Each line is counted and forgotten. A log of a month needs no more memory than one of an hour.",
  "inferred": "a Scanner keeps only the line it stands at" }
```

## literate-diff
A change told in the order that explains it, not in the order of the files. Each part has its reason, the lines it speaks of with `+` and `−`, and the unchanged lines around them folded.

- `commit`: one for the whole figure.
- `parts`: one or more, in the order to read them, each with
  - `title` and `text`: why this was done, or what it changes for the caller. What was typed shows below it;
  - `change`: `"added"` for lines that are new, `"removed"` for lines that are gone, `"same"` for a line that stays and matters to the change;
  - `path`, `line` and `has`. For `"added"` and `"same"` they cite the file as it is now, for `"removed"` the file at `commit`, with its line numbers there. All lines of a file that is new since then are `"added"`. A file that is gone is told as `"removed"` by the path it had;
  - `endLine`, only to choose some lines of a long change. Without it the part shows all lines that changed together at that place, at most 200. With `"same"`, all lines up to it have to be the same;
  - `oldPath` and `inferred`, where they apply.
- Lines that replaced others are shown with them, unless another part shows those.
- Codebook refuses a part whose line did not change the way you say, and names the lines that did. It lists what else changed in these files, so leave out what does not matter.

```json
{ "id": "ack-later", "kind": "literate-diff", "title": "Why a letter is no longer lost when the worker crashes",
  "point": "A crash now sends a letter twice instead of never. Of the two mistakes the code chooses the harmless one.",
  "commit": "8c04d7e",
  "parts": [
    { "title": "The gap in which a letter was lost", "text": "The job was ticked off before the letter went out. When the worker stopped between the two lines, nobody knew that a letter was missing.",
      "change": "removed", "path": "letters/worker.py", "line": 7, "has": "queue.done(job)" },
    { "title": "Ticked off only after the work", "text": "Until this line the queue still counts the job as open and gives it to the next worker after a crash.",
      "change": "added", "path": "letters/worker.py", "line": 11, "endLine": 12, "has": "else:" },
    { "title": "A mail server that is away stops nothing", "text": "The job goes back and is tried again later, while the worker goes on with the next one.",
      "change": "added", "path": "letters/worker.py", "line": 9, "endLine": 10, "has": "except OSError:" },
    { "title": "What did not have to change", "text": "The queue always kept a job until somebody ticked it off. The worker only did it too early.",
      "change": "same", "path": "letters/worker.py", "line": 6, "has": "job = queue.take()" }] }
```

## comparison-matrix
Things that do the same job, side by side, one property a row. The reader presses a value to keep the things that share it, or two names to see only those two.

- `things`: two or more, each `id`, `label` (its name, at most 200 characters) and a cited line that shows it (its class, its function). `endLine`, where its file holds other things as well: the last line of this one.
- `rows`: one or more, the property that decides most first. Each has `property` and `cells`, one for every thing. A cell has `thing` (its id), `value` (mostly a fact in a few words) and its proof, one of
  - `path`, `line`, `has`: the line that shows the value, with `inferred` where the value goes beyond it;
  - `absent`: a piece of code the thing would need for it and does not hold, such as `"expires"`. Codebook looks for it in the thing's file, or from its `line` to its `endLine`, however the code is wrapped and quoted, and refuses the cell when it is there. Without `value` the cell reads “Not found”. With one, the value goes beyond what is missing, so Codebook labels it as reasoning and names the piece;
  - `inferred` alone: a value that no line shows, such as what a library does. Codebook labels it as reasoning.
- Take the properties by which somebody chooses, not all that differ.
- Write the same value in the same words, or the reader cannot narrow the table by it.
- Put into `point` which one to take when, not that they differ.

```json
{ "id": "notifiers", "kind": "comparison-matrix", "title": "Which way to tell somebody that a job failed",
  "point": "Take the webhook when the message must not be missed: it alone hears that nobody took it, and tries again.",
  "things": [
    { "id": "mail", "label": "MailNotifier", "path": "src/Notify/MailNotifier.php", "line": 3, "has": "class MailNotifier" },
    { "id": "push", "label": "PushNotifier", "path": "src/Notify/PushNotifier.php", "line": 3, "has": "class PushNotifier" },
    { "id": "webhook", "label": "WebhookNotifier", "path": "src/Notify/WebhookNotifier.php", "line": 3, "has": "class WebhookNotifier" }],
  "rows": [
    { "property": "Knows whether it arrived", "cells": [
      { "thing": "mail", "value": "no", "inferred": "the mail server answers before it delivers" },
      { "thing": "push", "value": "yes", "path": "src/Notify/PushNotifier.php", "line": 8, "has": "$answer->ok()" },
      { "thing": "webhook", "value": "yes", "path": "src/Notify/WebhookNotifier.php", "line": 9, "has": "$answer->ok()" }] },
    { "property": "Tries again", "cells": [
      { "thing": "mail", "absent": "retry" },
      { "thing": "push", "absent": "retry" },
      { "thing": "webhook", "value": "yes", "path": "src/Notify/WebhookNotifier.php", "line": 7, "has": "$retry" }] }] }
```

## treemap
A map of a folder: each file and folder is as large as its share. The reader opens a folder and goes back. The list below the map names every part with its size; those too small for a cell of their own stand there behind a line that counts them.

- `root`: a folder of the project, or `"."` for all of it. `measure`: `"lines"` or `"files"`.
- `depth`: 1, 2 or 3, how many levels of folders the reader sees, the root's own content being the first.
- `parts`: optional, the folders or files whose size says something, the most important first. Each has `part` (its path), `text` (what it is for, and why it is large or small), a cited line in it that shows this (`path`, `line`, `has`), and `inferred` where it applies.
- `leaveOut`, only where files that nobody writes would fill the map (a lock file, generated code): their paths. The figure names them.
- Only files of the source index are measured. `point` says what the sizes mean for a reader, such as where to begin. Size is no worth: say so where the small part is the one to read.

```json
{ "id": "sizes", "kind": "treemap", "title": "Where to begin in the checker",
  "point": "Read src/parse first although it is small: every rule in the large src/rules works on the tree it makes.",
  "root": "src", "measure": "lines", "depth": 2,
  "parts": [
    { "part": "src/parse", "text": "Turns the text into a tree. Without it no rule can ask anything.", "path": "src/parse/tree.ts", "line": 2, "has": "function treeOf" },
    { "part": "src/rules", "text": "One file for each rule. They do not know each other, so read only the one you need.", "path": "src/rules/unused.ts", "line": 3, "has": "const unused: Rule" }] }
```

## Before you publish

- Operate the staged page: switch the versions, unfold a part, press a value and two names, open a folder.
- Does each text say why, and not only what became different? Does each sentence hold for the version it speaks of? A reader must not take what is gone for the code of today.
- On an update, compare again: the indexed file has changed, and with it the difference from the same commit. When the change is no longer worth telling, remove the figure.
