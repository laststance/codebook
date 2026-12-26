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

**The reader answers first** in a `quiz` and a `parsons-problem`. Codebook shows `point`, the reasons and the right answer only after that, so `title`, `question` and `task` must not give it away; nor may the sentence before the figure. Both stand after the text that explains the code, never instead of it. An answer is not saved and says nothing about what the reader has understood.

The examples below are from an invented project. Never copy their paths, lines or words.

## quiz

One question about the code. The reader presses an answer and at once sees why it is right or wrong, the right answer and its line.

- `question`: at most 200 characters. The code answers it, not a memory of the page.
- `right`: `text` (at most 80 characters) and the cited line that proves it. `point` says why it is right.
- `wrong`: 1 to 4 answers, each `text` and `why` (why it is not right, at most 200 characters). Write mistakes that somebody who read this code quickly would make, such as `<` read as `<=`; one that nobody would take asks nothing.
- `code`, where the reader needs it to answer: `path`, `line` and `endLine` of at most 16 lines. When the proving line is one of them, it lights up after the choice.
- Codebook puts the answers into an order of its own. Make them about equally long, and let only one be right.
- `inferred` may stand in `right` and in each of `wrong`.

```json
{ "id": "last-try", "kind": "quiz", "title": "When the upload gives up",
  "point": "The first try has the number 0, so the numbers 0, 1 and 2 are let through.",
  "question": "How often is the file sent when every try fails?",
  "code": { "path": "src/upload.ts", "line": 20, "endLine": 26 },
  "right": { "text": "3 times", "path": "src/upload.ts", "line": 21, "has": "attempt < 3; attempt += 1" },
  "wrong": [
    { "text": "2 times", "why": "It would, if the count began with 1." },
    { "text": "4 times", "why": "It would with <= in place of <." }] }
```

## parsons-problem

Lines of one function in a mixed order. The reader moves them, by buttons or by dragging, and presses **Check**: Codebook names the first place that is not right and gives the reason of the line that stands there. You name the lines; Codebook reads them, mixes them and knows their order from the source.

- `task`: what the lines do together, so that the order can be found by thinking, at most 200 characters.
- `code`: `path`, `line` and `endLine` of the function, at most 80 lines.
- `pieces`: 3 to 8 lines of it, each `line`, `has`, `why` and, for a statement over several lines, `endLine` (at most 6 lines). Take the lines whose order means something, and leave out closing brackets, comments, imports and lines that could stand anywhere. All of them belong to one function: two handlers beside each other have no order.
- `why`: what must have happened before this line, at most 200 characters. The reader sees it when the line stands too early, so it says what the line needs and not where it belongs.
- `anyOrder`: 1 to 3 sets of pieces that may stand in any order among themselves, for the reader whose other order is right too. Give such pieces an `id`, and name these in the set: `{ "pieces": ["from", "to"], "inferred": "…" }`. A set has 2 to 6 pieces that follow one another among the pieces, and a piece belongs to one set.
  - Go through every pair of neighbours: would the function do the same if they changed places? Then they belong into a set, or a reader who is right is told that they are not.
  - Codebook reads both lines and all that stands between them. It refuses a set in which one line sets what another one uses, stands inside another one, or can end the function (`return`, `throw`, a `break`); no reason changes that.
  - `inferred` says why the order does not matter, in a few words. In JavaScript and TypeScript a set needs it when one line calls or awaits something and the other one does too, or reads or changes what a call could reach, such as a property, and when one line writes a property and the other touches one; two plain values need none. In every other language a set always needs it. The reader sees it as reasoning.

```json
{ "id": "transfer-order", "kind": "parsons-problem", "title": "Moving money between two accounts",
  "point": "Everything that can fail stands before the first write.",
  "task": "transfer moves an amount and must never take money that is not there. Put its lines in order.",
  "code": { "path": "src/transfer.ts", "line": 8, "endLine": 24 },
  "pieces": [
    { "id": "from", "line": 9, "has": "const from = await load(fromId)", "why": "It needs nothing but the arguments." },
    { "id": "to", "line": 10, "has": "const to = await load(toId)", "why": "It needs nothing but the arguments." },
    { "line": 12, "has": "if (from.balance < amount)", "why": "It reads the balance, so the account has to be loaded." },
    { "line": 16, "has": "await save(from.id, from.balance - amount)", "why": "It writes, so the balance must have been compared." },
    { "line": 20, "has": "return receipt(from, to, amount)", "why": "A receipt for a transfer that was not written would be wrong." }],
  "anyOrder": [{ "pieces": ["from", "to"], "inferred": "load only reads, and neither account is needed for the other" }] }
```

## scene-player

One mechanism in scenes, with **Back**, **Next** and **Play**. The same things stand side by side in every scene; what changes is what they hold and what passes between them.

- `things`: 2 to 5 from left to right, each `id`, `label` (at most 24 characters) and a cited line that shows the thing. Neighbours are those that talk most.
- `scenes`: 3 to 12 in their order, each `text` (one sentence, at most 200 characters), the cited line that does it, and at least one of
  - `arrows`: 1 to 3, each `from` and `to` (ids of `things`; the same id twice is something the thing does by itself) and `label` (what passes, at most 40 characters);
  - `holds`: an object with what things hold from this scene on, at most 40 characters each, such as `{ "cache": "page 1, fresh" }`. It stays until another scene writes something else, so write only what changes; “empty” is something a thing can hold as well.
- One change in each scene. A scene in which nothing changes is refused: its sentence belongs into the scene before.
- Codebook draws the picture. Never describe a place, a size or a colour.

```json
{ "id": "stale-page", "kind": "scene-player", "title": "A page that is shown before it is fresh",
  "point": "The old copy is shown at once, and the new one replaces it later.",
  "things": [
    { "id": "view", "label": "PageView", "path": "src/page-view.tsx", "line": 6, "has": "function PageView" },
    { "id": "cache", "label": "pageCache", "path": "src/page-cache.ts", "line": 3, "has": "const pageCache = new Map()" },
    { "id": "server", "label": "/api/page", "path": "src/page-cache.ts", "line": 14, "has": "fetch('/api/page')" }],
  "scenes": [
    { "text": "The page was read a minute ago.", "path": "src/page-cache.ts", "line": 17, "has": "pageCache.set(key, page)", "holds": { "cache": "version 1", "view": "empty" } },
    { "text": "The view asks again and gets the old copy without waiting.", "path": "src/page-cache.ts", "line": 11, "has": "if (stored) show(stored)", "arrows": [{ "from": "cache", "to": "view", "label": "version 1" }], "holds": { "view": "version 1" } },
    { "text": "Behind it, the cache asks the server.", "path": "src/page-cache.ts", "line": 14, "has": "fetch('/api/page')", "arrows": [{ "from": "cache", "to": "server", "label": "GET /api/page" }] },
    { "text": "The answer replaces the copy, and the view shows it.", "path": "src/page-cache.ts", "line": 18, "has": "show(page)", "arrows": [{ "from": "cache", "to": "view", "label": "version 2" }], "holds": { "cache": "version 2", "view": "version 2" } }] }
```

## scrollytelling

A text in parts beside the source. While the reader goes down the text, the lines of the part they are at stay in view and light up; a press on a heading does the same.

- `parts`: 3 to 8, each `heading` (the fact of this part, at most 60 characters), `text` (at most 400 characters), the cited line and, where the part is about more than one, `endLine` (at most 8 lines).
- Order the parts as the reader needs them, mostly from top to bottom. Two parts about the same lines are one part.
- When all parts lie within 24 lines of one file, the code stays and only the light moves. Take such a piece where you can. Where it is higher than the reader's window, Codebook shows of it only the lines around those of the part.
- `text` explains what the lines do not say by themselves. When every part is one short sentence, `numbered-callouts` is read sooner.

```json
{ "id": "import-story", "kind": "scrollytelling", "title": "How a large file is imported",
  "point": "The file is never whole in memory, and a broken line does not stop the others.",
  "parts": [
    { "heading": "The file comes in pieces", "text": "A stream gives 64 KB at a time. The next piece is read only when the lines of this one are saved, so memory stays the same for every size of file.", "path": "src/import.ts", "line": 12, "has": "for await (const piece of stream)" },
    { "heading": "A piece does not end with a line", "text": "The last text of a piece is mostly the start of a line. It is kept and put before the next piece; without that, one line in every 64 KB would be cut in two.", "path": "src/import.ts", "line": 14, "endLine": 16, "has": "const lines = (rest + piece).split('\\n')" },
    { "heading": "Broken lines are counted", "text": "A line that is no record goes into a list with its number. The import goes on, and the page shows the list at the end.", "path": "src/import.ts", "line": 19, "has": "broken.push(lineNumber)" }] }
```

## Before you publish

- Answer your own quiz from the code alone. Could another answer be defended? Then change the question.
- For each two neighbours of a `parsons-problem`, ask once more whether they could change places. When Codebook refuses a set, the refusal says which line needs which: do not write another reason, leave the line out of the set.
- Go through the scenes with **Next**: does each sentence tell what changed in the picture?
- Read a `scrollytelling` without its code. A part that only reads the lines aloud goes.
