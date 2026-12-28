# Codebook: small models

Read this after Codebook's `SKILL.md`; its rules for this kind of request hold here too.

Read `references/explainer-patterns.md` first: how to choose, the slot in the page, the fields every record has (`id`, `kind`, `title`, `point`) and how to cite a line hold here too.

A small model is a rule of the source with its numbers left open: the reader changes a number and sees what the rule makes of it. You write the rule as data, formulas included. Codebook calculates and draws it, and says beside it all the time that it is no real execution. It runs no code of the project and none of yours.
Take one only when a number of the source decides something the reader wants to try; when one sentence says it, write the sentence.

The page's field needs `"version": 2`: `"explainers": { "version": 2, "records": [ … ] }`. The page's other figures may stand in the same list.

| The question | `kind` |
| --- | --- |
| One number decides: what changes when it is larger or smaller? | `live-figure` |
| Several numbers decide together: what does the rule say for mine? | `reactive-document` |
| One step is simple, but what builds up after many of them? | `simulation` |
| A setting has several values worth comparing: what does each do? | `small-multiples` |
| Two ways to do the same: what makes them differ? | `side-by-side-mechanism` |

## Steps

1. Read the lines that hold the rule. Work out by hand what it gives for two different inputs; these are `expect`.
2. Write `inputs`, then `tables` and `values` as the source calculates them, then `show` and `say`.
3. Run the publisher with `--render-only`. It names every mistake at once, tries each input at both of its ends, alone and together with the others, and compares `expect` with the model. When a result differs, find out which is wrong, the formula or your result. Never change `expect` only to pass.

## Fields

| Field | What it holds |
| --- | --- |
| `sources` | The cited lines (`path`, `line`, `has`) that hold the rule |
| `simplifies` | What the model leaves out or fixes: every case in which the program does something else |
| `inputs` | What the reader changes (below): 1 to 3; up to 5 in a `reactive-document`, up to 4 in a `simulation`, up to 2 in `small-multiples` |
| `lists` | Optional. Constants by name: numbers, texts, `true`, `false` or lists of them |
| `tables` | Optional. Rows by name (below) |
| `values` | Optional. Single results: a name with its formula |
| `show` | One or more parts of the figure (below) |
| `say` | The result in words, and what it means for the reader; or a list of `{ "when": formula, "text": … }`, of which the first that holds is shown and the last has no `when` |
| `expect` | Two or more results you worked out from the source: `{ "with": { "wait": 0 }, "is": "calls == 4" }`. `is` reads a table or a value of the model; inputs you leave out keep their `start` |

**An input** is `{ "type": "number", "id", "label", "min", "max", "step", "start", "unit" }`; `unit` is optional, and `max` and `start` are reached from `min` in whole steps. `start` is the value the source has. One input may be a number the source fixes, so that the reader can try another one: say so in `simplifies`.

**A table** has `from`, a formula that gives a list and makes one row for each item, or `rows`, a written list of objects in which a text that starts with `=` is a formula. `columns` gives each further column its formula. It is calculated for each row and may read the columns before it.

**Names** start with a letter and hold letters, digits and `_`. Every input, list, table and value has a name of its own.

## Formulas

A formula is one line of text, at most 240 characters. It has no loops, no assignments and no other functions than these. Signs bind as in TypeScript, but nothing is converted: a condition is `true` or `false`, never a number or a text.

- Values: `12`, `0.5`, `'text'`, `true`, `false`, `[1, 2]`, a name.
- Signs: `+ - * / %`, `== != < <= > >=`, `and`, `or`, `not`, `condition ? one : other`, `( )`. `+` joins texts as TypeScript does: `'at ' + 0.1234` is `at 0.1234`, and `true` stays `true`. `not a == b` turns the whole comparison round.
- `list[0]` is the first item, `waits[1].ms` a column of the second row, `waits.ms` that column of all rows as a list.
- In a column, `it` is the item of the row, `row` its place from 0, `last` the last place. `prev.to` reads a column of the row before (ask `row == 0 ? … : prev.to`), `next.at` a written field of the row after, `next.it` its item (`row == last ? … : next.it`).
- Numbers: `min(a, b)`, `max(a, b)`, `abs(x)`, `floor(x)`, `ceil(x)`, `round(x, digits)`, `fixed(x, digits)`, `pow(base, exponent)`; `min`, `max` and `sum` also take one list. Digits go up to 6. Decimals calculate as in TypeScript, so compare `round(x, 2) == 0.3`.
- Lists: `range(1, 4)` is 1, 2, 3, 4; `len(list)`; `count(list)` counts the `true` ones; `slice(list, from, to)` without the item at `to`; `join(list, ', ')`.
- For each item, read as `it`: `each(list, it * 2)`, `pick(list, it > 3)`, `sortBy(list, -it)`, `all(list, it > 0)`. Over a table the columns are read by their names: `pick(waits, ms > 100)`.
- Texts: `len(text)`, `text[0]`, `slice(text, 0, 3)`, `text(12)`. They count whole signs: an emoji is one here and two in TypeScript's `length`; say so in `simplifies` where that matters.

In every shown text, `{formula}` puts a result in: `"{calls} calls"`. `{{` shows a brace. A number stands whole up to three decimals or six digits (`0.0004`, `1.25`); a longer one is rounded behind a sign that says so (`≈0.333`), so write `{round(x, 2)}` for fewer digits. `true` and `false` read as yes and no.

## Parts of `show`

- `{ "type": "timeline", "from": 0, "to": 16, "unit": "s", "lanes": [ … ] }`: one or more lanes over one axis of times, rows or bytes. `from` and `to` are numbers or formulas, and everything drawn lies between them for every input. A lane has `label` and one of
  - `"marks": { "rows", "at", "text" }`: a point for each row; one or two characters stand in it, a longer text beside it, and without `text` it is a dot;
  - `"spans": { "rows", "from", "to", "text" }`: a length for each row, with `text` in it where it fits.
- `{ "type": "bars", "rows", "label", "size", "text" }`: a bar for each row; `size` is a formula. The longest bar fills the width; `to`, a number or a formula, is the full width instead, so that a bar can be seen to fill up to a limit.
- `{ "type": "prose", "text" }`: sentences. An input that stands in them alone, as `{people}`, is a field the reader changes there.

`rows` is the name of a table or a formula that gives a list; the other formulas of the part then read `it`, `row`, `last` and the columns by their names. `marks` and `spans` may have `when`, a formula: only rows for which it holds are drawn. `marks`, `spans`, `bars` and a line of `say` may have `tone`:
`"hot"` for the result the figure is about, `"good"`, `"bad"`, `"dim"`, or a formula that gives one of these or `''`.

Keep it small: the result in `say`, one part that shows why. A second part or a second colour needs a reason.

The examples below are from invented programs. Never copy their paths, lines or words.

## live-figure

One control, the figure and the sentence, all from the same calculation.

```json
{ "id": "parts", "kind": "live-figure", "title": "What a larger part size saves",
  "point": "The last part holds only what is left, so a larger part does not always save a request.",
  "sources": [
    { "path": "src/upload.ts", "line": 4, "has": "PART_SIZE = 8" },
    { "path": "src/upload.ts", "line": 11, "has": "Math.min(start + PART_SIZE, file.size)" }],
  "simplifies": "A file of 30 MB. The source has a fixed part size of 8 MB; here you can change it.",
  "inputs": [{ "type": "number", "id": "part", "label": "Part size", "min": 5, "max": 30, "step": 1, "start": 8, "unit": "MB" }],
  "lists": { "file": 30 },
  "tables": { "parts": { "from": "range(1, ceil(file / part))", "columns": { "start": "(it - 1) * part", "end": "min(start + part, file)" } } },
  "show": [{ "type": "timeline", "from": 0, "to": 30, "unit": "MB", "lanes": [
    { "label": "Parts", "spans": { "rows": "parts", "from": "start", "to": "end", "text": "{it}", "tone": "row == last ? 'hot' : ''" } }] }],
  "say": "The file is sent in {len(parts)} parts; the last one holds {file - parts[len(parts) - 1].start} MB.",
  "expect": [
    { "with": { "part": 8 }, "is": "len(parts) == 4" },
    { "with": { "part": 30 }, "is": "len(parts) == 1 and parts[0].end == 30" }] }
```

## reactive-document

The rule as sentences whose numbers the reader changes. `show` holds at least one `prose` part, in which an input stands as `{id}`; an input that stands in no sentence gets a slider below. Bars or a timeline may follow.

```json
{ "id": "group-price", "kind": "reactive-document", "title": "What a group pays",
  "point": "From ten people on, everyone pays less, so ten can cost less than nine.",
  "sources": [{ "path": "src/price.ts", "line": 7, "has": "people >= 10 ? price * 0.8 : price" }],
  "simplifies": "Leaves out the discount for children.",
  "inputs": [
    { "type": "number", "id": "people", "label": "People", "min": 1, "max": 30, "step": 1, "start": 9 },
    { "type": "number", "id": "price", "label": "Price of a ticket", "min": 5, "max": 50, "step": 5, "start": 20, "unit": "€" }],
  "values": { "ticket": "people >= 10 ? price * 0.8 : price", "total": "people * ticket" },
  "show": [{ "type": "prose", "text": "A group of {people} buys tickets for {price} € each. Everyone pays {ticket} €." }],
  "say": [
    { "when": "people >= 10", "text": "The group pays {total} € instead of {people * price} €.", "tone": "good" },
    { "text": "The group pays {total} €. {10 - people} more would lower the price for all." }],
  "expect": [
    { "with": { "people": 9, "price": 20 }, "is": "total == 180" },
    { "with": { "people": 10, "price": 20 }, "is": "total == 160" }] }
```

## simulation

A rule that runs over time. One input has the type `clock` and the same fields as a number, at most 240 steps: its slider has a **Run** button, and only the reader starts it. Make one row for each step with `range(0, now)` and let each row go on from `prev`. The clock keeps its own control, so `prose` never holds it alone; `say` may name it.

```json
{ "id": "tank", "kind": "simulation", "title": "When the buffer overflows",
  "point": "Three lines in and two out fill the buffer after eight ticks.",
  "sources": [
    { "path": "src/buffer.ts", "line": 3, "has": "LIMIT = 10" },
    { "path": "src/buffer.ts", "line": 12, "has": "buffer.splice(0, 2)" }],
  "simplifies": "Lines come evenly; the source gets them in bursts.",
  "inputs": [
    { "type": "clock", "id": "now", "label": "Tick", "min": 0, "max": 20, "step": 1, "start": 0 },
    { "type": "number", "id": "lines", "label": "Lines a tick", "min": 1, "max": 5, "step": 1, "start": 3 }],
  "lists": { "limit": 10 },
  "tables": { "ticks": { "from": "range(0, now)", "columns": {
    "left": "row == 0 ? 0 : max(0, prev.held - 2)", "lost": "max(0, left + lines - limit)", "held": "left + lines - lost" } } },
  "values": { "held": "ticks[len(ticks) - 1].held", "lost": "sum(ticks.lost)" },
  "show": [{ "type": "bars", "rows": "[held]", "label": "Buffer", "size": "it", "to": "limit", "text": "{it} of {limit}", "tone": "held == limit ? 'bad' : 'hot'" }],
  "say": "At tick {now} the buffer holds {held} lines, and {lost} were lost.",
  "expect": [
    { "with": { "now": 7, "lines": 3 }, "is": "held == 10 and lost == 0" },
    { "with": { "now": 8, "lines": 3 }, "is": "held == 10 and lost == 1" }] }
```

## small-multiples

The same small figure for each value of one setting, all over one scale. `cases` has `id`, the name the formulas read, and two or more `values`, each with `is` (a number or a text) and `label`, a text that may hold results. The inputs change all of them at once. `say` stands for all cases, so it cannot read the name of the cases.

```json
{ "id": "page-sizes", "kind": "small-multiples", "title": "How many requests a list needs",
  "point": "Above the length of the list, a larger page saves nothing.",
  "sources": [{ "path": "src/list.ts", "line": 9, "has": "offset += pageSize" }],
  "simplifies": "Every request takes 200 ms, one after the other.",
  "inputs": [{ "type": "number", "id": "items", "label": "Items", "min": 10, "max": 100, "step": 10, "start": 50 }],
  "cases": { "id": "size", "values": [
    { "is": 10, "label": "10 a page: {calls}" }, { "is": 25, "label": "25 a page: {calls}" }, { "is": 50, "label": "50 a page: {calls}" }] },
  "values": { "calls": "ceil(items / size)" },
  "show": [{ "type": "timeline", "from": 0, "to": 2000, "unit": "ms", "lanes": [
    { "label": "Requests", "spans": { "rows": "range(1, calls)", "from": "(it - 1) * 200", "to": "it * 200" } }] }],
  "say": "The list has {items} items.",
  "expect": [
    { "with": { "size": 10, "items": 50 }, "is": "calls == 5" },
    { "with": { "size": 50, "items": 50 }, "is": "calls == 1" }] }
```

## side-by-side-mechanism

Two ways with the same parts, one beside the other over one scale. `cases` has two `values`; a formula asks which one it stands in, as `way == 'whole'`. When only one of the two is in the source, say so in `simplifies`.

```json
{ "id": "read-ways", "kind": "side-by-side-mechanism", "title": "Reading a file whole or in pieces",
  "point": "Pieces keep one piece in memory, whatever the size of the file.",
  "sources": [{ "path": "src/import.ts", "line": 6, "has": "createReadStream(path)" }],
  "simplifies": "The source reads in pieces of 64 KB. Reading the file whole is not in it and stands here for comparison.",
  "inputs": [{ "type": "number", "id": "size", "label": "File", "min": 64, "max": 1024, "step": 64, "start": 512, "unit": "KB" }],
  "cases": { "id": "way", "values": [
    { "is": "whole", "label": "Whole: {held} KB in memory" }, { "is": "pieces", "label": "In pieces: {held} KB in memory" }] },
  "values": { "held": "way == 'whole' ? size : 64" },
  "show": [{ "type": "bars", "rows": "[held]", "label": "Memory", "size": "it", "text": "{it} KB", "tone": "'hot'" }],
  "say": "The same file of {size} KB, read twice.",
  "expect": [
    { "with": { "way": "whole", "size": 512 }, "is": "held == 512" },
    { "with": { "way": "pieces", "size": 1024 }, "is": "held == 64" }] }
```

## Before you publish

- Operate the staged page: move each input to both ends. Does the sentence stay true, and is `point` what the reader sees?
- Compare the formula with the cited line sign by sign: `<` or `<=`, the first item 0 or 1, what happens at zero.
- Write into `simplifies` every case of the source the formulas do not have.
