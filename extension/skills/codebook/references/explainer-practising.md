# Codebook: questions, scenes and long texts

Read this after Codebook's `SKILL.md`; its rules for this kind of request hold here too.

Read `references/explainer-patterns.md` first: how to choose, the slot in the page, the fields every record has (`id`, `kind`, `title`, `point`), how to cite a line (`path`, `line`, `has`) and when to add `inferred` hold here too.

The page's field needs `"version": 3`: `"explainers": { "version": 3, "records": [ … ] }`. The page's other figures may stand in the same list.

| What you want for the reader | `kind` |
| --- | --- |
| They notice that they read a line wrongly | `quiz` |
| They can write these lines in the right order themselves | `parsons-problem` |
| They see what each part holds and sends at every moment | `scene-player` |
| They read a longer text and always see the lines it speaks of | `scrollytelling` |

**The reader answers first** in a `quiz` and a `parsons-problem`. Codebook shows `point`, the reasons and the right answer only after that, so `title`, `question` and `task` must not give it away; nor may the sentence before the figure. Codebook does not look for that: read them once as somebody who does not know the answer. Both stand after the text that explains the code, never instead of it. An answer is not saved and says nothing about what the reader has understood.

The examples below are from invented programs. Never copy their paths, lines or words.

## quiz

One question about the code. The reader presses an answer and at once sees why it is right or wrong, the right answer and its line.

- `question`: the code answers it, not a memory of the page. Ask for something that matters when one uses or changes this code.
- `right`: `text` and the cited line that proves it. `point` says why it is right.
- `wrong`: 1 to 25 answers, each `text` and `why`: what one has to misread to think so, and what the code does instead. Write mistakes that somebody who read this code quickly would make, such as `<` read as `<=`; one that nobody would take asks nothing.
- `code`, where the reader needs it to answer: `path`, `line` and `endLine` of at most 200 lines; the fewer, the better. When the proving line is one of them, it lights up after the choice.
- Codebook puts the answers into an order of its own. Make them about equally long, and let only one be right.
- `inferred` may stand in `right` and in each of `wrong`.

```json
{ "id": "last-try", "kind": "quiz", "title": "When the upload gives up",
  "point": "The first try has the number 0, so the numbers 0, 1 and 2 are let through. A server that is away gets three requests, not two.",
  "question": "How often is the file sent when every try fails?",
  "code": { "path": "src/upload.ts", "line": 20, "endLine": 26 },
  "right": { "text": "3 times", "path": "src/upload.ts", "line": 21, "has": "attempt < 3; attempt += 1" },
  "wrong": [
    { "text": "2 times", "why": "It would, if the count began with 1. Here the first try is number 0." },
    { "text": "4 times", "why": "It would with <= in place of <. The number 3 is never let in." }] }
```

## parsons-problem

Lines of one function in a mixed order. The reader moves them, by buttons or by dragging, and presses **Check**: Codebook names the first place that is not right and gives the reason of the line that stands there. You name the lines; Codebook reads them, mixes them and knows their order from the source.

- `task`: what the lines do together, so that the order can be found by thinking.
- `code`: `path`, `line` and `endLine` of the function.
- `pieces`: two or more lines of it, each `line`, `has`, `why` and, for a statement over several lines, `endLine` (at most 40 lines). Take the lines whose order means something, and leave out closing brackets, comments, imports and lines that could stand anywhere. All of them belong to one function: two handlers beside each other have no order.
- `why`: what must have happened before this line, and what would go wrong otherwise. The reader sees it when the line stands too early, so it says what the line needs and not where it belongs.
- `anyOrder`: sets of pieces that may stand in any order among themselves, for the reader whose other order is right too. Give such pieces an `id`, and name these in the set: `{ "pieces": ["from", "to"], "inferred": "…" }`. A set has two or more pieces that follow one another among the pieces, and a piece belongs to one set.
  - Go through every pair of neighbours: would the function do the same if they changed places? Then they belong into a set, or a reader who is right is told that they are not.
  - Codebook reads both lines and all that stands between them. It refuses a set in which one line sets what another one uses, stands inside another one, or can end the function (`return`, `throw`, a `break`); no reason changes that.
  - `inferred` says why the order does not matter. In JavaScript and TypeScript a set needs it when one line calls or awaits something and the other one does too, or reads or changes what a call could reach, such as a property, and when one line writes a property and the other touches one; two plain values need none. In every other language a set always needs it. The reader sees it as reasoning.

```json
{ "id": "transfer-order", "kind": "parsons-problem", "title": "Moving money between two accounts",
  "point": "Everything that can fail stands before the first write, so a refused transfer leaves both accounts as they were.",
  "task": "transfer moves an amount and must never take money that is not there. Put its lines in order.",
  "code": { "path": "src/transfer.ts", "line": 8, "endLine": 24 },
  "pieces": [
    { "id": "from", "line": 9, "has": "const from = await load(fromId)", "why": "It needs nothing but the arguments." },
    { "id": "to", "line": 10, "has": "const to = await load(toId)", "why": "It needs nothing but the arguments." },
    { "line": 12, "has": "if (from.balance < amount)", "why": "It reads the balance, so the account has to be loaded." },
    { "line": 16, "has": "await save(from.id, from.balance - amount)", "why": "It writes. Without the comparison before it, an account could go below zero." },
    { "line": 20, "has": "return receipt(from, to, amount)", "why": "A receipt promises that the money has moved, so the write comes first." }],
  "anyOrder": [{ "pieces": ["from", "to"], "inferred": "load only reads, and neither account is needed for the other" }] }
```

## scene-player

One mechanism in scenes, with **Back**, **Next** and **Play**. The same things stand side by side in every scene; what changes is what they hold and what passes between them.

- `things`: 1 to 8 from left to right, each `id`, `label` (at most 24 characters) and a cited line that shows the thing. Neighbours are those that talk most.
- `scenes`: two or more in their order, each `text` (what happens, and why now), the cited line that does it, and where they apply
  - `arrows`: each `from` and `to` (ids of `things`; the same id twice is something the thing does by itself) and `label` (what passes, at most 40 characters);
  - `holds`: an object with what things hold from this scene on, at most 40 characters each, such as `{ "cache": "page 1, fresh" }`. It stays until another scene writes something else, so write only what changes; “empty” is something a thing can hold as well.
- One change in each scene. A scene in which nothing changes is right where that is the point: a copy is still fresh, so nobody asks.
- Codebook draws the picture. Never describe a place, a size or a colour.

```json
{ "id": "lost-worker", "kind": "scene-player", "title": "What becomes of a job whose worker crashes",
  "point": "A claim ends by itself after a minute, so the job is free again although nobody gave it back.",
  "things": [
    { "id": "first", "label": "First worker", "path": "worker.go", "line": 12, "has": "func Run(" },
    { "id": "job", "label": "Row of the job", "path": "claim.go", "line": 8, "has": "UPDATE jobs" },
    { "id": "second", "label": "Second worker", "path": "worker.go", "line": 12, "has": "func Run(" }],
  "scenes": [
    { "text": "The first worker takes the job and writes down until when it counts as taken.", "path": "claim.go", "line": 9, "has": "SET claimed_until", "arrows": [{ "from": "first", "to": "job", "label": "claims it" }], "holds": { "first": "the job", "job": "taken until 12:01", "second": "nothing" } },
    { "text": "The second worker asks as well and gets nothing: the claim still holds.", "path": "claim.go", "line": 10, "has": "claimed_until < now()", "arrows": [{ "from": "second", "to": "job", "label": "asks" }] },
    { "text": "The first worker crashes. The row stays as it is, because nobody is left to change it.", "path": "claim.go", "line": 10, "has": "claimed_until", "inferred": "a process that ended runs no more code", "holds": { "first": "crashed" } },
    { "text": "After 12:01 the claim is over. The second worker gets the job and starts it from the beginning.", "path": "claim.go", "line": 10, "has": "claimed_until < now()", "arrows": [{ "from": "second", "to": "job", "label": "claims it" }], "holds": { "job": "taken until 12:03", "second": "the job" } }] }
```

## scrollytelling

A text in parts beside the source. While the reader goes down the text, the lines of the part they are at stay in view and light up; a press on a heading does the same.

- `parts`: 2 to 40, each `heading` (the fact of this part, at most 200 characters), `text`, the cited line and, where the part is about more than one, `endLine` (at most 40 lines).
- Order the parts as the reader needs them, mostly from top to bottom. Two parts about the same lines are one part.
- When all parts lie within 24 lines of one file, the code stays and only the light moves. Take such a piece where you can. Where it is higher than the reader's window, Codebook shows of it only the lines around those of the part.
- `text` explains what the lines do not say by themselves. When every part is one short sentence, `numbered-callouts` is read sooner.

```json
{ "id": "import-story", "kind": "scrollytelling", "title": "Why a file of any size can be imported",
  "point": "The file is never whole in memory, and a broken line does not stop the others.",
  "parts": [
    { "heading": "The file comes in pieces", "text": "A stream gives 64 KB at a time. The next piece is read only when the lines of this one are saved, so memory stays the same for every size of file.", "path": "src/import.ts", "line": 12, "has": "for await (const piece of stream)" },
    { "heading": "A piece does not end with a line", "text": "The last text of a piece is mostly the start of a line. It is kept and put before the next piece; without that, one line in every 64 KB would be cut in two.", "path": "src/import.ts", "line": 14, "endLine": 16, "has": "const lines = (rest + piece).split('\\n')" },
    { "heading": "Broken lines are counted", "text": "A line that is no record goes into a list with its number. The import goes on, and the page shows the list at the end.", "path": "src/import.ts", "line": 19, "has": "broken.push(lineNumber)" }] }
```

## Before you publish

- Answer your own quiz from the code alone. Could another answer be defended? Then change the question.
- For each two neighbours of a `parsons-problem`, ask once more whether they could change places. When Codebook refuses a set, the refusal says which line needs which: do not write another reason, leave the line out of the set.
- Go through the scenes with **Next**: does each sentence tell why the picture changed, or why it did not?
- Read a `scrollytelling` without its code. A part that only reads the lines aloud goes.
