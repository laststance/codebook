# Codebook: figures that help to read code

Read this after Codebook's `SKILL.md`; its rules for this kind of request hold here too.

Read `references/explainer-patterns.md` first: how to choose, the slot in the page, the fields every record has (`id`, `kind`, `title`, `point`), how to cite a line and when to write `inferred` hold here too.

The page's field needs `"version": 3`: `"explainers": { "version": 3, "records": [ … ] }`. The page's other figures may stand in the same list.

You choose lines and write words. Codebook reads the rest from the source: the code, what your lines leave out, the levels of detail, the fields of a type, the pieces a learner chooses from. Never type code into a record; the one thing you write yourself is the grammar of a `railroad-diagram`, which Codebook compares with the source.

JavaScript and TypeScript, also in `.vue`, `.svelte` and `.astro` files, are read by a parser. A file with a mistake in its syntax cannot be read, and the refusal says so.

**Words of a text.** `linked-highlighting` and `details-on-demand` have a `text` of one to five plain sentences, at most 500 characters. `words` copies a few words from it, at most 60 characters, exactly as they stand there and so that they stand there once. Write the text first, so that it reads well with nothing pressed, and choose the words afterwards.

**The piece of code.** Where a record has `code`, it is `path`, `line` and `endLine`, the lines the figure shows. Every other `line` of that record lies in them and needs no `path`.

The examples below are from an invented project. Never copy their paths, lines or words.

## linked-highlighting

A short, dense piece of code beside its explanation. The reader presses words, and the signs they stand for light up; pressing signs lights their words.

- `text`: what the code says, in plain sentences.
- `code`: at most 20 lines; one to five read best.
- `links`: 2 to 8, each `words` and `pieces`, 1 to 4 pieces of the shown lines that mean this, each `line` and `has`. Here `has` may be a single sign, such as `*`. When it stands on the line more than once, add `nth`, counted from the left, or copy more of the line. `inferred` where the signs alone do not say it.
- Link every part of the code the reader has to know; a sign that no word explains is a gap in the text.

```json
{ "id": "ticket-form", "kind": "linked-highlighting", "title": "What a ticket number looks like",
  "point": "Two capital letters, a dash and at least four digits.",
  "text": "A number begins with two capital letters. After a dash come four digits or more. Nothing may stand before or behind it.",
  "code": { "path": "src/ticket.ts", "line": 6, "endLine": 6 },
  "links": [
    { "words": "two capital letters", "pieces": [{ "line": 6, "has": "[A-Z]{2}" }] },
    { "words": "four digits or more", "pieces": [{ "line": 6, "has": "\\d{4,}" }] },
    { "words": "Nothing may stand before or behind it", "pieces": [{ "line": 6, "has": "^" }, { "line": 6, "has": "$" }] }] }
```

## pseudocode

A function in a few plain steps, each beside the lines it stands for. The reader reads the steps alone or with their lines.

- `code`: the whole function, at most 60 lines.
- `steps`: 2 to 12 in the order of the code, each `line`, `has`, `endLine` when it covers more than one line, and `text`: what happens, for someone who does not know the language, at most 120 characters. `inferred` where it applies.
- Each line belongs to one step at most. A step for an `if` or a loop names the line of its condition, and what stands inside has a step of its own, or the step covers it whole when that is one thought; Codebook moves a step in as far as its code.
- Codebook marks the lines no step names as **Left out**. Leave out only what the answer does not need, such as a log line. A step for two to six lines is right; one for every line is no help.

```json
{ "id": "book-seat", "kind": "pseudocode", "title": "What bookSeat does",
  "point": "A seat is written down only after nobody else has it.",
  "code": { "path": "src/seats.ts", "line": 10, "endLine": 19 },
  "steps": [
    { "line": 11, "has": "find(", "text": "Look for a booking of this seat." },
    { "line": 12, "endLine": 14, "has": "if (taken)", "text": "Somebody has it: stop and say who." },
    { "line": 16, "endLine": 17, "has": "insert(", "text": "Write the new booking down and send the ticket." }] }
```

## details-on-demand

A few sentences that a reader who knows the words reads without stopping. A press on a word opens what it means here, with its lines, below the text.

- `text`: the whole answer in short.
- `details`: 2 to 8, each `words` and a cited line (`path`, `line`, `has`, and `endLine` for up to 8 lines) where the word is code, with `text`, at most 300 characters, when the lines need words, and `inferred` for what they do not show, such as what a browser or a library does.
- Take words a newcomer would ask about, and claims a careful reader would check. Do not repeat the sentence in the detail.

```json
{ "id": "night-sync", "kind": "details-on-demand", "title": "How the shop gets new prices",
  "point": "Once a night, and a failed night keeps the old prices.",
  "text": "Every night a job asks the supplier for a price list and swaps it in as a whole. A list with a gap is thrown away.",
  "details": [
    { "words": "a job", "path": "src/jobs.ts", "line": 5, "has": "schedule('0 2 * * *'", "text": "It runs at two o'clock.", "inferred": "the scheduler reads the time of the server" },
    { "words": "swaps it in as a whole", "path": "src/prices.ts", "line": 21, "endLine": 24, "has": "transaction(", "text": "The old list goes and the new one comes in one transaction, so no visitor sees half of each." },
    { "words": "A list with a gap", "path": "src/prices.ts", "line": 14, "has": "rows.some(", "text": "One row without a price is enough." }] }
```

## variable-level-of-detail

A file or a class at three levels: **Names**, **Main calls** and **All code**. Codebook makes the levels from the structure of the source; you write a sentence for each name that matters.

- **Names** shows the functions, types and, in JavaScript and TypeScript, exported values with your sentences. **Main calls** adds the calls to functions of this file or taken from another one, what a function returns or throws, and the statements these stand in. **All code** shows the rest.
- `code`: at most 400 lines with at least two names, best a whole file or class without its imports; below about 20 lines `numbered-callouts` says more. In the other languages Codebook reads functions and types in braces, and `def` and `class` of Python and Ruby.
- `parts`: 1 to 20, each `line`, `has` and `text`: what this function is for, at most 120 characters. `line` is the first line of a function, a type or an exported value; a refusal lists the lines Codebook found.
- Say why the function is there, not what its name says already.

```json
{ "id": "mail-queue", "kind": "variable-level-of-detail", "title": "What the mail queue offers",
  "point": "Others only add a mail; the queue decides when it is sent.",
  "code": { "path": "src/mail-queue.ts", "line": 4, "endLine": 26 },
  "parts": [
    { "line": 4, "has": "function addMail", "text": "The one way in: it stores the mail and wakes the sender." },
    { "line": 11, "has": "function sendNext", "text": "Sends one mail and calls itself until none is left." },
    { "line": 22, "has": "function putBack", "text": "Keeps a mail that failed for the next round." }] }
```

## type-expansion

A type with the fields it has in the end. A name in a field's type opens into its own fields, in place.

- `declarations`: 1 to 8 cited lines, each the first line of an `interface`, `type`, `class` or `enum` of TypeScript, a `struct` or `enum` of Rust, a `struct`, `class`, `actor` or `enum` of Swift, or a `struct` or `interface` of Go. The first one is shown open. Add one for each type in **another** file that a field leads to; Codebook finds those of the same file itself.
- A name leads into another file where the source says so: in TypeScript through its import, also a renamed one and one through an `index.ts`; in Rust through the module path of its `use`, also one through a `pub use`; in Go within the folder. In Swift the cited type with that name counts. A type of a library with the same name stays a name.
- Of TypeScript Codebook works out `extends`, `&`, `Omit`, `Pick`, `Partial`, `Required`, `Readonly`, `keyof` and two interfaces of one name, shows where each field comes from and strikes out what was left out. The functions of a class stand in one sentence, and those of a class it extends in another; a base class in another file is cited too, also when it holds functions alone. What it cannot read, such as a type of a library, a condition or `{ [K in Keys]: … }`, stays a name or is named as not read.
- `notes`: optional, 1 to 8, each `type`, `field` and `text` (at most 200 characters): why a field is there or differs. `type` is the name of the opened type whose row it is. `inferred` where it applies.

```json
{ "id": "order-row", "kind": "type-expansion", "title": "What a row of the order list holds",
  "point": "An order without its card, and with the total as a text.",
  "declarations": [
    { "path": "src/order-list.ts", "line": 3, "has": "type OrderRow" },
    { "path": "src/order.ts", "line": 1, "has": "interface Order" }],
  "notes": [{ "type": "OrderRow", "field": "total", "text": "Written with its currency, ready for the screen." }] }
```

## faded-worked-example

The same steps at two to four places of the source. The first place is shown in full; then more and more of the last steps are left to the reader, who chooses the piece and gets the reason at once.

- `steps`: 2 to 5 texts, at most 60 characters each: what is done at every place, without the answer.
- `examples`: 2 to 4, each `title` and `lines`, one cited line for each step in the order of the steps, with `why` (at most 200 characters): why this piece belongs here. `inferred` where it applies.
- The wrong answers are the pieces of the other examples at the same step, so `has` holds the part that differs, and no piece may be right in two examples. Codebook refuses an example whose pieces are the same everywhere.
- Take it for something the reader will do themselves: add a route, a reducer case, a test, a migration. `point` says when one does it, not how.

```json
{ "id": "add-command", "kind": "faded-worked-example", "title": "Adding a command to the bot",
  "point": "Every command is one entry: a word, a check and an answer.",
  "steps": ["Name the word people type", "Say who may use it", "Give the answer"],
  "examples": [
    { "title": "Show the time", "lines": [
      { "path": "src/commands.ts", "line": 4, "has": "word: 'time'", "why": "People type this word." },
      { "path": "src/commands.ts", "line": 5, "has": "may: everyone", "why": "The time is no secret." },
      { "path": "src/commands.ts", "line": 6, "has": "answer: () => clock()", "why": "It needs nothing from the message." }] },
    { "title": "Close a room", "lines": [
      { "path": "src/commands.ts", "line": 9, "has": "word: 'close'", "why": "It names what happens to the room." },
      { "path": "src/commands.ts", "line": 10, "has": "may: owners", "why": "Only its owner may close a room." },
      { "path": "src/commands.ts", "line": 11, "has": "answer: ({ room }) => close(room)", "why": "The room comes from the message." }] }] }
```

## railroad-diagram

The forms a pattern, a small grammar or a command accepts, as tracks from left to right: what stands on a track is needed, a way around it means that it may be missing, a way back that it may come again. The reader types a text and sees how far it gets.

- `rules`: 1 to 8. The first is the whole form; the others are parts it names. Each has `name`, `is` (its grammar, at most 240 characters), the cited line that defines it, and optionally `text` (what it stands for, at most 120 characters) and `inferred`.
- For the first rule cite the line with the regular expression that defines the form, where the source has one. Codebook compares both over all texts of one line and refuses tracks that take others, naming the shortest one. Where the line holds several expressions, copy the one that is meant into `has`. Where nothing can prove the tracks, the first rule needs `inferred`: what in the source takes these forms, such as “the function reads the sign first, then the digits”.
- `samples`: 2 to 6 texts of one line, at most 120 characters, with `fits`, `true` or `false`, at least one of each. Take them from the tests or the documents of the source where they stand there. Codebook sends each over the tracks and refuses a rule that answers otherwise.

A grammar is written with these parts; a blank between them means nothing.

| Part | Means |
| --- | --- |
| `'GET'` or `"it's"` | this text, blanks in it included: `' --port '` |
| `[0-9a-f]`, `[^,;]` | one sign of these, or one that is none of them; `\d`, `\w` and `\s` in brackets mean what they do in a regular expression (`\\d` in JSON), and no other letter behind a `\` has a meaning: write `[^0-9]` for `\D` |
| `.` | any one sign |
| `<path>` | any signs but a blank, at least one; the word is yours |
| `digits` | the rule of that name; it may name itself, though not at its start |
| `a b` and `a \| b` | one behind the other; one of them |
| `a?`, `a*`, `a+`, `a{4}`, `a{2,4}`, `a{2,}` | may be missing; any number; at least one; so many times |
| `( … )` | belongs together |

Write what the source accepts, also where that looks wrong, and in both cases for an expression with the flag `i`: `[gG] [eE] [tT]`. When a regular expression has no `$`, show what it matches, or let more follow: end the rule with `.*`.
A regular expression that is only a part of the check needs `inferred` too, as in `z.string().min(3).regex(/^[a-z]+$/)`: write the whole form, `[a-z]{3,}`, and in `inferred` that `min(3)` asks for three. So does one that looks ahead (`(?=…)`): no tracks can show it, so take `linked-highlighting` when it matters. And so does one without the flag `u` that counts signs, such as `/^.{1,3}$/`: it counts 😀 as two, and the tracks as one.
A further rule that cites a regular expression of its own is compared with it, too; when it stands for a part of one, copy that part into `has`.

```json
{ "id": "size-form", "kind": "railroad-diagram", "title": "How a size is written",
  "point": "A number and a unit; only the number may have a fraction.",
  "rules": [
    { "name": "size", "is": "number ('px' | 'rem' | '%')", "path": "src/size.ts", "line": 3, "has": "(px|rem|%)" },
    { "name": "number", "is": "[0-9]+ ('.' [0-9]+)?", "path": "src/size.ts", "line": 3, "has": "\\d+(\\.\\d+)?" }],
  "samples": [{ "text": "1.5rem", "fits": true }, { "text": "12", "fits": false }, { "text": ".5rem", "fits": false }] }
```

## Before you publish

- Press every word and every button of the staged page. Is what lights up, opens or fills in really what the words say?
- `pseudocode`: read the steps alone. Do they answer the question?
- `variable-level-of-detail`: does the level **Names** answer it with your sentences alone?
- `railroad-diagram`: try three texts of your own, one that ends too early among them, and compare with the source.
