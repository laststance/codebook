# Codebook: Explainer Patterns

Read this after Codebook's `SKILL.md`; its rules for this kind of request hold here too.

An Explainer Pattern is a figure that answers one question about code sooner than a paragraph does. You write a record: plain data that names files and lines. Codebook checks it, reads those lines from the source and draws the figure, with its buttons, its links and its text for a screen reader. Never type code, HTML or a script into a record.

## Choose

1. Write down the question the figure answers, for a Wiki in the plan and before any page or script exists. Without a question there is no figure; a Wiki of twelve or more explained code files needs one on every page, and no page needs more than its questions do.
2. Take the simplest pattern that answers it. When a sentence answers it as soon, write the sentence.
3. Put the answer into `point`. Prose beside the figure adds to it and never repeats it, so shorten a paragraph the figure replaces. In a `quiz` and a `parsons-problem` the reader answers first, and Codebook shows `point` after that.

| The question | What the code looks like | Pattern |
| --- | --- | --- |
| Several conditions decide together: what happens in each case, and is one forgotten? | guards one after the other, `&&` and `\|\|`, nested `if`, options that exclude each other | `decision-table` |
| Which files and lines does one action pass through, and who calls whom? | one call that goes on through two or more files | `code-step-tour` |
| One piece of code: which three to six lines matter, and why? | a function whose order matters: a check before a write, a copy, a `finally` | `numbered-callouts` |
| Who asks whom, in which order, without the code? | calls that go forth and come back between parts: client and server, a hook and its caller | a sequence diagram: a `sequence` diagram of `references/deepwiki.md` |
| Which branch is taken, and where does each one end? | ways that part and meet again, a loop, a state that leads to several others | a flowchart: a `flow` diagram of `references/deepwiki.md` |
| Where does something live, and where do I begin to read? | folders whose names do not tell what is in them | `annotated-file-tree` |
| Which component draws which, and where does a value come from? | components inside components, a prop that is handed down | `component-tree` |
| What happens inside this one call? | a function that calls three or more others, two or more deep | `call-tree` |
| What is this project made with, and where does each part run? | a manifest, a file of containers, a client beside a server | `stack-diagram` |
| Which part may import which, and is there a circle? | three or more folders or packages that import each other | `dependency-structure-matrix` |
| I want to change this spot of the screen: which file is it? | a page of many components, each in a file of its own | `ui-to-code-map` |
| The whole is too large for one drawing: how does it look from far and from near? | a system of several running parts, each with parts of its own | `semantic-zoom` |
| What feeds what, with ways that part and meet? | data that goes through steps, a queue, a cache | a `flow` diagram with `data` arrows |
| One place changed: how did it work before, and how does it work now? | a few lines replaced since an earlier commit of the repository | `before-after-toggle` |
| A change in several places: what was done, in which order does it make sense, and why? | a fix, a refactoring or a migration that Git shows in several places or files | `literate-diff` |
| Several things do the same job: what does each one have, and which one fits? | two to six stores, adapters, hooks or options beside each other | `comparison-matrix` |
| How large is each part, and where does most of the code stand? | a repository or a package with many folders of unequal size | `treemap` |
| What does each sign of this short code mean? | many signs in one to a few lines: a regular expression, a schedule, a long condition | `linked-highlighting` |
| What does this function do, step by step, for someone who does not read its language? | one function of 8 to 60 lines whose steps plain words can name | `pseudocode` |
| A few sentences answer it, but which words stand for code, and is each claim true? | a flow told in one paragraph, whose words belong to several files | `details-on-demand` |
| What does this file or class offer, and what does one of its functions call? | 40 to 400 lines with several functions | `variable-level-of-detail` |
| Which fields does this type have in the end? | `extends`, `&`, `Omit`, `Pick`, fields whose types have fields | `type-expansion` |
| How does the reader write one more of these? | the same steps at two to four places: a route, a reducer case, a test | `faded-worked-example` |
| Which texts are accepted: what may be missing, come again or be exchanged? | a regular expression, a parser, the options of a command, a route pattern | `railroad-diagram` |
| A number decides: what changes when the reader takes another one? | a limit, a delay, a size, a rate | a small model: `references/explainer-models.md` |
| The same parts stay: what does each hold and send at every moment? | a cache, a lock, a queue, a handshake: state that lives on while calls come and go | `scene-player`: `references/explainer-practising.md` |
| Why does it work like this, stop by stop, where each stop needs a paragraph? | one long function, or one way through files, that is read from top to bottom | `scrollytelling`: `references/explainer-practising.md` |
| What does a quick reader get wrong here? | `<` beside `<=`, a default, a missing `await`, a copy that is none | `quiz`: `references/explainer-practising.md` |
| Could the reader write this in the right order themselves? | steps that other files repeat: check, open, write, close | `parsons-problem`: `references/explainer-practising.md` |

The seven rows from `annotated-file-tree` to `semantic-zoom` have their fields in `references/explainer-structure.md`.
The four rows from `before-after-toggle` to `treemap` have theirs in `references/explainer-comparing.md`.
The seven rows from `linked-highlighting` to `railroad-diagram` have theirs in `references/explainer-reading.md`.

**Four boxes in a row are a sentence.** A flowchart in which each box only follows the one before leaves nothing to decide: write the sentence, and give the figure to a question of the page that has a branch, an order between parts or lines that matter.

These are all patterns this version draws in a Wiki page. A figure of recorded values stands only in a saved replay: `references/explainer-recorded.md` has those.

## Put a figure into a Wiki page

A flowchart and a sequence diagram go into the page's `diagrams`, as `references/deepwiki.md` says; the last example below is one. Every other pattern is a record.

The page's entry in `codebook-wiki.json` gets `"explainers": { "version": 1, "records": [ … ] }` beside its `diagrams`, and its `contentHtml` gets one empty `<figure data-codebook-explainer="ID"></figure>` for each record, where the reader needs the answer. ID is the record's `id`. A page holds at most 24 records.

Version 1 has the three patterns described below. Another reference file names the version its patterns need; write the highest one a figure of the page needs.

## What every record has

| Field | Meaning |
| --- | --- |
| `id` | A letter first, then letters, digits, `-` or `_`, at most 48; no other record of the page has it |
| `kind` | The pattern's name from the table above |
| `title` | What the figure is about, at most 80 characters |
| `point` | The answer in one sentence, at most 200 characters |

**Cite a line** with `path`, `line` and `has`. `path` is the file from the project's root and stands in `includedSources`. `line` counts from 1. `has` is a piece copied from that line, 3 to 200 characters. Read the file with its line numbers first: Codebook compares the piece with the line, refuses the record when they differ and names the line where the piece stands.

**Say only what the line shows.** When a row, a step or a callout also says what a framework or a library does with the line, or why somebody wrote it, add `inferred` with that reason in a few words (at most 120 characters). Codebook labels it as reasoning. Check each item against this rule before you publish: does the cited line itself show what the words say?

**Text is plain text** in the page's language: no HTML, no Markdown. A field that is not listed here is refused.

**Never repeat a hidden value.** On a line that names a password, a token or credentials, Codebook shows `[masked]` from the first quotation mark or digit on: cite a piece of the line that stands before it. In settings, scripts and comments everything behind the name is hidden; a value over several lines hides all of them. Every other line of the page's files that repeats the value, in whatever way it writes it, is hidden whole; a very short value and one plain word that the same file also writes openly are not. Cite lines outside, or write a sentence.

No text of a record, its id included, may repeat a hidden value, from any file the figures of the page name or read. The refusal names the place in the record and the line of the source, not the value. Read that line: the value can be an ordinary word that stands in quotes there, such as `"search"` in `<Input data-token={id} type="search">`. Say it in another word. The words of a message, a comment or a document, such as “Invalid credentials”, may be said, and so may the address a visitor is sent to (`redirect('/welcome')`).

The examples below are from an invented project. Never copy their paths, lines or words.

## decision-table

Every combination of the conditions with its result. The reader presses yes or no at each condition and the row that fits lights up.

- `conditions`: 1 to 4, each `id`, `label` (a statement that is true or false, at most 60 characters) and the cited line that decides it. `true` means that the cited piece holds: for “A user has this e-mail” cite `user`, not `!user`.
- `rows`: 2 to 16, each `when`, `result` (at most 120 characters), the cited line that gives the result, and `inferred` where it applies. `when` names every condition's `id` with `true`, `false` or `"any"`.
- **Read the branch before you write its row.** Which case reaches a `return` is for you to read: Codebook compares it only where the line says it itself, as in `if (user) return page`. Go through the rows once more and follow each case through the source.
- Exactly one row answers each combination. When an early `return` leaves the function, the later conditions are `"any"` in that row.

```json
{ "id": "cache-hit", "kind": "decision-table", "title": "When the cache answers",
  "point": "Only a fresh entry answers without the network.",
  "conditions": [
    { "id": "stored", "label": "The key is stored", "path": "src/cache.ts", "line": 12, "has": "entries.has(key)" },
    { "id": "fresh", "label": "The entry is younger than its limit", "path": "src/cache.ts", "line": 14, "has": "age < entry.limit" }],
  "rows": [
    { "when": { "stored": false, "fresh": "any" }, "result": "It is fetched and stored.", "path": "src/cache.ts", "line": 12, "has": "return load(key)" },
    { "when": { "stored": true, "fresh": true }, "result": "The stored value is returned.", "path": "src/cache.ts", "line": 14, "has": "return entry.value" },
    { "when": { "stored": true, "fresh": false }, "result": "It is fetched again.", "path": "src/cache.ts", "line": 15, "has": "return load(key)" }] }
```

## code-step-tour

One action through several files. Codebook draws the files with their steps, an arrow between the parts for each step, and the code of the step the reader is at.

- `parts`: 2 to 6, who acts, from left to right: each `id`, `label` (at most 24 characters) and a cited line that shows the part (its function, its component, its table).
- `steps`: 2 to 12 in the order they run, each `from` and `to` (ids of `parts`; the same id twice is a step inside one part), `label` (what happens, at most 40 characters), the cited line that makes it happen (the call, not the function it calls), and where useful `endLine` (the lines of this step, at most 8), `text` (at most 200 characters), `inferred` and `otherPath`.
- Every step starts at a part an earlier step reached, and every part is reached.
- **A tour follows one path that can really happen.** A step that cites a `return` or a `throw` leaves its function, and no later step goes on in it. No word of yours changes that; four things do:
  - The line does not return on this path: end `has` before the return, `if (!user)` of `if (!user) return null`. Leave such a check out when it only stops another case.
  - The function runs again: cite the line that calls it, between the two steps. A `return` that calls its own function (`return 1 + walk(next)`, not `queue.walk()`) does so itself. A call in another file does not count when that file can only mean its own function of that name.
  - A `try` stands around the line: a step in its `catch`, `except` or `finally` may follow, and behind a `catch` the function goes on after the whole `try`, never in the block the error left, unless a loop begins it again. A `catch` that always returns or throws goes on nowhere.
  - The tour also shows another case: the first step of that case carries `otherPath` with its name, at most 60 characters (“Nobody has this e-mail”). Codebook draws it as another path. Often a `decision-table` or a sentence beside the figure says it sooner.

```json
{ "id": "save-note", "kind": "code-step-tour", "title": "From the Save button to the file",
  "point": "The note is written before the list is told.",
  "parts": [
    { "id": "form", "label": "NoteForm", "path": "src/note-form.tsx", "line": 8, "has": "function NoteForm" },
    { "id": "store", "label": "saveNote", "path": "src/store.ts", "line": 20, "has": "function saveNote" },
    { "id": "list", "label": "NoteList", "path": "src/note-list.tsx", "line": 5, "has": "function NoteList" }],
  "steps": [
    { "from": "form", "to": "store", "label": "sends the text", "path": "src/note-form.tsx", "line": 15, "has": "saveNote(text)" },
    { "from": "store", "to": "store", "label": "writes the file", "path": "src/store.ts", "line": 23, "has": "await writeFile(" },
    { "from": "store", "to": "list", "label": "says that notes changed", "path": "src/store.ts", "line": 24, "has": "emit('changed')", "inferred": "NoteList listens to this event" }] }
```

## numbered-callouts

One piece of code with a number at each line that matters, and the same numbers beside the reasons. Pressing a reason lights its line.

- `code`: `path`, `line` and `endLine`: the lines shown, at most 40. About 20 keep the code and its reasons in one view.
- `callouts`: 3 to 6, each `line` (inside the shown lines, one callout a line), `has`, `text` (what the line is for, at most 200 characters) and `inferred` where it applies. Codebook numbers them from top to bottom.
- Read the line in its function before you write its `text`. Words that a script makes from the shape of a line (“This line returns the value”) fit any line; the publisher refuses them once they stand on three pages.

```json
{ "id": "retry", "kind": "numbered-callouts", "title": "How a failed request is tried again",
  "point": "Three tries at most, each after a longer wait.",
  "code": { "path": "src/retry.ts", "line": 3, "endLine": 14 },
  "callouts": [
    { "line": 4, "has": "tries < 3", "text": "The third failure is the last one." },
    { "line": 9, "has": "2 ** tries", "text": "The wait doubles with each try." },
    { "line": 12, "has": "throw error", "text": "The caller gets the last error unchanged." }] }
```

## A sequence diagram

It stands in `diagrams`, not in `explainers`, and quotes the whole text of each cited line. `nodes` are the parts from left to right, `edges` the messages in their order.

```json
{ "id": "save-error", "kind": "sequence", "title": "What the form learns when the disk is full",
  "caption": "The form gets the error of the write; the list is never told.",
  "nodes": [
    { "id": "form", "label": "NoteForm", "sources": [{ "path": "src/note-form.tsx", "line": 8, "endLine": 8, "quote": "export function NoteForm() {" }] },
    { "id": "store", "label": "saveNote", "sources": [{ "path": "src/store.ts", "line": 20, "endLine": 20, "quote": "export async function saveNote(text: string) {" }] }],
  "edges": [
    { "id": "send", "from": "form", "to": "store", "label": "saveNote(text)", "kind": "call", "sources": [{ "path": "src/note-form.tsx", "line": 15, "endLine": 15, "quote": "    await saveNote(text)" }] },
    { "id": "write", "from": "store", "to": "store", "label": "writes the file", "kind": "call", "sources": [{ "path": "src/store.ts", "line": 23, "endLine": 23, "quote": "  await writeFile(notesPath, text)" }] },
    { "id": "fail", "from": "store", "to": "form", "label": "throws the error on", "kind": "return", "condition": "the write fails", "sources": [{ "path": "src/store.ts", "line": 23, "endLine": 23, "quote": "  await writeFile(notesPath, text)" }] }] }
```

## Before you publish

- Read each figure as someone who does not know the code. Does `point` answer the question? Is every row, step and callout true, not only its line number right?
- Run the publisher with `--render-only`. A refusal names every place to correct and, for a cited line, the right one. Correct the record so that it says what the source does; never bend a record only to pass the check.
- Look at the staged page: press the buttons, and read each figure once in the light and once in the dark theme.
- On an update, read the lines a figure cites again, and correct or remove a figure whose code changed.
- Keep a record whose `version` or `kind` this Codebook does not know: the page then says that the figure needs a newer Codebook. Raise `version` only to the number that the reference of a new figure names.
