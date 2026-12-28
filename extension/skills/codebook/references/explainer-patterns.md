# Codebook: Explainer Patterns

Read this after Codebook's `SKILL.md`; its rules for this kind of request hold here too.

An Explainer Pattern is a figure that answers one question about code sooner than a paragraph does. You write a record: plain data that names files and lines, with your explanation. Codebook checks it, reads those lines from the source and draws the figure, with its buttons, its links and its text for a screen reader. Never type code, HTML or a script into a record.

## Choose

1. Start with the reader: what would somebody who does not know this code ask here, and what is hard to understand about it? Write that question down. Without one there is no figure, and what words explain best has none.
2. Take the simplest pattern that answers it. A figure that says no more than its sentence can go: write the sentence.
3. Put the answer into `point`. Into the other texts goes what the code does not say by itself: why a step is there, what would go wrong without it, what depends on it. The reader sees the lines beside your words, so never read them aloud.
4. Prose beside the figure adds to it and never repeats it, so shorten a paragraph the figure replaces. In a `quiz` and a `parsons-problem` the reader answers first, and Codebook shows `point` after that.

| The question | What makes it hard to see in the code | Pattern |
| --- | --- | --- |
| Several conditions decide together: what happens in each case, and is one forgotten? | they stand in several places, or one of them hides behind an early `return` | `decision-table` |
| Which files and lines does one action pass through, and who calls whom? | each file shows only its own piece of the way | `code-step-tour` |
| One piece of code: which lines matter, and why? | a line does not tell its own reason: an order that has to stay, a copy, a `finally` | `numbered-callouts` |
| Who asks whom, in which order, without the code? | calls go forth and come back, and one part waits for another | a sequence diagram: a `sequence` diagram of `references/deepwiki.md` |
| Which branch is taken, and where does each one end? | ways part and meet again, a loop, a state that leads to several others | a flowchart: a `flow` diagram of `references/deepwiki.md` |
| Where does something live, and where do I begin to read? | the names of the folders do not tell what is in them | `annotated-file-tree` |
| Which component draws which, and where does a value come from? | a value is handed down through components that do not use it | `component-tree` |
| What happens inside this one call? | its work is spread over functions that call others | `call-tree` |
| What is this project made with, and where does each part run? | no single file says which part runs in which process | `stack-diagram` |
| Which part may import which, and is there a circle? | folders or packages that import each other | `dependency-structure-matrix` |
| I want to change this spot of the screen: which file is it? | a screen of many components, each in a file of its own | `ui-to-code-map` |
| The whole is too large for one drawing: how does it look from far and from near? | several running parts, each with parts of its own | `semantic-zoom` |
| What feeds what, with ways that part and meet? | data goes through steps, a queue, a cache | a `flow` diagram with `data` arrows |
| One place changed: how did it work before, and how does it work now? | the reason for the code of today lies in what stood there before | `before-after-toggle` |
| A change in several places: what was done, in which order does it make sense, and why? | the places make sense only together | `literate-diff` |
| Several things do the same job: what does each one have, and which one fits? | they look alike, and the choice hangs on where they differ | `comparison-matrix` |
| How large is each part, and where does most of the code stand? | folders of very unequal size | `treemap` |
| What does each sign of this short code mean? | many signs in little room: a regular expression, a schedule, a long condition | `linked-highlighting` |
| What does this function do, step by step, for someone who does not read its language? | the syntax hides a simple idea | `pseudocode` |
| A few sentences answer it, but which words stand for code, and is each claim true? | the words belong to several files | `details-on-demand` |
| What does this file or class offer, and what does one of its functions call? | it is long, and what matters is spread over it | `variable-level-of-detail` |
| Which fields does this type have in the end? | `extends`, `&`, `Omit`, `Pick`, fields whose types have fields | `type-expansion` |
| How does the reader write one more of these? | the same steps stand at several places: a route, a command, a test | `faded-worked-example` |
| Which texts are accepted: what may be missing, come again or be exchanged? | a regular expression, a parser, the options of a command, a route pattern | `railroad-diagram` |
| A number decides: what changes when the reader takes another one? | a limit, a delay, a size, a rate | a small model: `references/explainer-models.md` |
| The same parts stay: what does each hold and send at every moment? | state lives on while calls come and go: a cache, a lock, a queue, a handshake | `scene-player`: `references/explainer-practising.md` |
| Why does it work like this, stop by stop, where each stop needs a paragraph? | one long function, or one way through files, that is read from top to bottom | `scrollytelling`: `references/explainer-practising.md` |
| What does a quick reader get wrong here? | `<` beside `<=`, a default, a missing `await`, a copy that is none | `quiz`: `references/explainer-practising.md` |
| Could the reader write this in the right order themselves? | steps that other files repeat: check, open, write, close | `parsons-problem`: `references/explainer-practising.md` |

The seven rows from `annotated-file-tree` to `semantic-zoom` have their fields in `references/explainer-structure.md`.
The four rows from `before-after-toggle` to `treemap` have theirs in `references/explainer-comparing.md`.
The seven rows from `linked-highlighting` to `railroad-diagram` have theirs in `references/explainer-reading.md`.

These are all patterns this version draws in a Wiki page. A figure of recorded values stands only in a saved replay: `references/explainer-recorded.md` has those.

## Put a figure into a Wiki page

A flowchart and a sequence diagram go into the page's `diagrams`, as `references/deepwiki.md` says; the last example below is one. Every other pattern is a record.

The page's entry in `codebook-wiki.json` gets `"explainers": { "version": 1, "records": [ … ] }` beside its `diagrams`, and its `contentHtml` gets one empty `<figure data-codebook-explainer="ID"></figure>` for each record, where the reader needs the answer. ID is the record's `id`.

Version 1 has the three patterns described below. Another reference file names the version its patterns need, and a field that came later says so here (**version 4**). Write the highest one a figure of the page needs.

## What every record has

| Field | Meaning |
| --- | --- |
| `id` | A letter first, then letters, digits, `-` or `_`, at most 48; no other record of the page has it |
| `kind` | The pattern's name from the table above |
| `title` | What the figure is about, in words the reader knows, at most 200 characters |
| `point` | The answer, mostly in one sentence |

**Room for the reason.** A text that explains (`point`, `text`, `result`, `why`, `inferred` and their like) may have 2,000 characters. Write the whole reason with its condition and its exception, in as few words as that needs. A label inside a drawing is short because its place is; its field names the limit.

**Cite a line** with `path`, `line` and `has`. `path` is the file from the project's root and stands in `includedSources`. `line` counts from 1. `has` is a piece copied from that line, 3 to 200 characters. Read the file with its line numbers first: Codebook compares the piece with the line, refuses the record when they differ and names the line where the piece stands.

**Say only what the line shows.** When a row, a step or a callout also says what a framework or a library does with the line, or why somebody wrote it, add `inferred` with that reason. Codebook labels it as reasoning, and often it is what explains most. Check each item against this rule before you publish: does the cited line itself show what the words say?

**Text is plain text** in the page's language: no HTML, no Markdown. A field that is not listed here is refused.

**Never repeat a hidden value.** Codebook shows `[masked]` in place of a written value that could be a credential: a text given to a name such as `password`, `apiKey` or `token`, and one that looks drawn at random beside such a name. The code around it can be read and cited: cite a piece of the line that does not touch the value. In settings, scripts and comments the value needs no quotation marks; one over several lines is hidden on all of them. Every other line of the page's files that repeats the value, in whatever way it writes it, is hidden whole; a very short value and one plain word that the same file also writes openly are not. Cite lines outside, or write a sentence.

No text of a record, its id included, may repeat a hidden value, from any file the figures of the page name or read. The refusal names the place in the record and the line of the source, not the value. Read that line: the value can be an ordinary word, such as `"draft"` in `const secret = "draft"`. Say it in another word. The words of a message, a comment or a document, such as “Connection closed”, may be said, and so may the address a visitor is sent to (`redirect('/help')`).

The examples below are from invented programs. Never copy their paths, lines or words.

## decision-table

Every combination of the conditions with its result. The reader presses yes or no at each condition and the row that fits lights up.

- `conditions`: 1 to 6, each `id`, `label` (a statement that is true or false, at most 200 characters) and the cited line that decides it. `true` means that the cited piece holds: for “The file is there” cite `found`, not `!found`. A rule with more conditions is told by two tables.
- `rows`: each `when`, `result` (what happens, and why that is right for this case), the cited line that gives the result, and `inferred` where it applies. `when` names every condition's `id` with `true`, `false` or `"any"`.
- **Read the branch before you write its row.** Which case reaches a `return` is for you to read: Codebook compares it only where the line says it itself, as in `if (found) return page`. Go through the rows once more and follow each case through the source.
- The figure opens with the first row lit, so begin with the ordinary case.
- Exactly one row answers each combination. When an early `return` leaves the function, the later conditions are `"any"` in that row.
- **A combination that never comes** says so (**version 4**): `"cannotHappen": true` in place of `result`, with the line that rules it out, or without a line and with the reason in `inferred`. Never make up a result for it.

```json
{ "id": "when-colours", "kind": "decision-table", "title": "When the output has colours",
  "point": "What the user asks for counts first; without a word from them, only a terminal gets colours.",
  "conditions": [
    { "id": "plain", "label": "--no-color was given", "path": "src/color.rs", "line": 12, "has": "args.no_color" },
    { "id": "forced", "label": "--color was given", "path": "src/color.rs", "line": 15, "has": "args.color" },
    { "id": "terminal", "label": "The output goes to a terminal", "path": "src/color.rs", "line": 18, "has": "is_terminal()" }],
  "rows": [
    { "when": { "plain": true, "forced": false, "terminal": "any" }, "result": "No colours: somebody who asks for plain text gets it everywhere.", "path": "src/color.rs", "line": 13, "has": "return false" },
    { "when": { "plain": false, "forced": true, "terminal": "any" }, "result": "Colours, also through a pipe: this is how one keeps them for a pager.", "path": "src/color.rs", "line": 16, "has": "return true" },
    { "when": { "plain": false, "forced": false, "terminal": true }, "result": "Colours: a person is looking at it.", "path": "src/color.rs", "line": 18, "has": "is_terminal()" },
    { "when": { "plain": false, "forced": false, "terminal": false }, "result": "No colours: in a file their codes would stand between the words.", "path": "src/color.rs", "line": 18, "has": "is_terminal()" },
    { "when": { "plain": true, "forced": true, "terminal": "any" }, "cannotHappen": true, "path": "src/args.rs", "line": 9, "has": "conflicts_with", "inferred": "the reader of the options stops with a message before any other code runs" }] }
```

## code-step-tour

One action through several files. Codebook draws the files with their steps, an arrow between the parts for each step, and the code of the step the reader is at.

- `parts`: 1 to 8, who acts, from left to right: each `id`, `label` (at most 24 characters) and a cited line that shows the part (its function, its component, its table).
- `steps`: 2 or more in the order they run, each `from` and `to` (ids of `parts`; the same id twice is a step inside one part), `label` (what happens, at most 40 characters), the cited line that makes it happen (the call, not the function it calls), and where useful `endLine` (the lines of this step, at most 40), `text` (why it happens here), `inferred`, `startedBy` and `otherPath`.
- Every step starts at a part an earlier step reached, and every part is reached.
- **What nobody of the path calls starts by itself** (**version 4**): a timer, a worker that asks a queue, the next request. The first step of such a part carries `startedBy`, which says what starts it, and Codebook draws it as a new start.
- **A tour follows one path that can really happen.** A step that cites a `return` or a `throw` leaves its function, and no later step goes on in it. No word of yours changes that; four things do:
  - The line does not return on this path: end `has` before the return, `if (!file)` of `if (!file) return null`. Leave such a check out when it only stops another case.
  - The function runs again: cite the line that calls it, between the two steps. A `return` that calls its own function (`return 1 + walk(next)`, not `queue.walk()`) does so itself. A call in another file does not count when that file can only mean its own function of that name.
  - A `try` stands around the line: a step in its `catch`, `except` or `finally` may follow, and behind a `catch` the function goes on after the whole `try`, never in the block the error left, unless a loop begins it again. A `catch` that always returns or throws goes on nowhere.
  - The tour also shows another case: the first step of that case carries `otherPath` with its name (“The photo is too large”). Codebook draws it as another path. Often a `decision-table` or a sentence beside the figure says it sooner.

```json
{ "id": "photo-preview", "kind": "code-step-tour", "title": "From an uploaded photo to its preview",
  "point": "The upload only leaves a job behind. Another process makes the preview, so nobody waits for it.",
  "parts": [
    { "id": "upload", "label": "receive_photo", "path": "web/upload.py", "line": 14, "has": "def receive_photo" },
    { "id": "queue", "label": "JobQueue", "path": "jobs/queue.py", "line": 5, "has": "class JobQueue" },
    { "id": "worker", "label": "run_worker", "path": "jobs/worker.py", "line": 8, "has": "def run_worker" },
    { "id": "preview", "label": "make_preview", "path": "jobs/preview.py", "line": 6, "has": "def make_preview" }],
  "steps": [
    { "from": "upload", "to": "queue", "label": "leaves a job", "path": "web/upload.py", "line": 21, "has": "queue.add(", "text": "The visitor gets the answer right after this line. Making the preview here would keep them waiting for it." },
    { "from": "worker", "to": "queue", "label": "asks for the next job", "path": "jobs/worker.py", "line": 11, "has": "queue.take()", "startedBy": "A process of its own, which asks once a second whether there is work." },
    { "from": "worker", "to": "preview", "label": "makes the preview", "path": "jobs/worker.py", "line": 13, "has": "make_preview(job.path)", "text": "The job holds only the path of the photo, so the queue stays small however large the photos are." }] }
```

## numbered-callouts

One piece of code with a number at each line that matters, and the same numbers beside the reasons. Pressing a reason lights its line.

- **A remark says what the line is for,** not what it does: what would go wrong without it, what depends on it, why it stands here and not earlier. Read the line in its function first. Words that fit any line (“This line returns the value”) help nobody.
- `callouts`: one or more, each `line` (inside `code`, one callout a line), `has`, `text` and `inferred` where it applies. Codebook numbers them from top to bottom.
- `code`: `path`, `line` and `endLine` of the piece, mostly a whole function. Of more than 40 lines Codebook shows the first, the last and those near a callout, and says how many it leaves out between them.

```json
{ "id": "safe-save", "kind": "numbered-callouts", "title": "How the settings are saved",
  "point": "The new file is written beside the old one and takes its place at the end, so a crash never leaves half a file.",
  "code": { "path": "src/settings.rs", "line": 20, "endLine": 31 },
  "callouts": [
    { "line": 22, "has": "File::create(&draft)", "text": "A second file. Until the last step, every other program still reads the old settings." },
    { "line": 26, "has": "sync_all()", "text": "Waits until the disk has the text. Without it, a power cut after the next step could leave an empty file under the right name." },
    { "line": 29, "has": "rename(&draft, path)", "text": "The one moment in which the settings change.", "inferred": "the file system swaps a name in a single step" }] }
```

## A sequence diagram

It stands in `diagrams`, not in `explainers`, and quotes the whole text of each cited line. `nodes` are the parts from left to right, `edges` the messages in their order.

```json
{ "id": "no-answer", "kind": "sequence", "title": "What the command says when the station is silent",
  "caption": "The command still answers, with the last report it kept. That is why each report carries its hour.",
  "nodes": [
    { "id": "main", "label": "main", "sources": [{ "path": "main.go", "line": 12, "endLine": 12, "quote": "func main() {" }] },
    { "id": "station", "label": "station.Ask", "sources": [{ "path": "station/ask.go", "line": 20, "endLine": 20, "quote": "func Ask(place string) (Report, error) {" }] },
    { "id": "kept", "label": "kept.Last", "sources": [{ "path": "kept/last.go", "line": 9, "endLine": 9, "quote": "func Last(place string) Report {" }] }],
  "edges": [
    { "id": "ask", "from": "main", "to": "station", "label": "asks for the weather", "kind": "call", "sources": [{ "path": "main.go", "line": 18, "endLine": 18, "quote": "\treport, err := station.Ask(place)" }] },
    { "id": "fail", "from": "station", "to": "main", "label": "gives up", "kind": "return", "condition": "no answer within two seconds", "sources": [{ "path": "station/ask.go", "line": 27, "endLine": 27, "quote": "\t\treturn Report{}, err" }] },
    { "id": "last", "from": "main", "to": "kept", "label": "takes the last report", "kind": "call", "sources": [{ "path": "main.go", "line": 20, "endLine": 20, "quote": "\t\treport = kept.Last(place)" }] }] }
```

## Before you publish

- Read each figure as someone who does not know the code. Does `point` answer the question? Does each text say something the lines do not? Is every row, step and callout true, not only its line number right?
- Run the publisher with `--render-only`. A refusal names every place to correct and, for a cited line, the right one. Correct the record so that it says what the source does; never bend a record only to pass the check.
- Look at the staged page: press the buttons, and read each figure once in the light and once in the dark theme.
- On an update, read the lines a figure cites again, and correct or remove a figure whose code changed.
- Keep a record whose `version` or `kind` this Codebook does not know: the page then says that the figure needs a newer Codebook. Raise `version` only to the number that the reference of a new figure names.
