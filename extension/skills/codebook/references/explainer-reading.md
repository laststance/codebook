# Codebook: figures that help to read code

Read this after Codebook's `SKILL.md`; its rules for this kind of request hold here too.

Read `references/explainer-patterns.md` first: how to choose, the slot in the page, the fields every record has (`id`, `kind`, `title`, `point`), how to cite a line and when to write `inferred` hold here too.

The page's field needs `"version": 3`: `"explainers": { "version": 3, "records": [ … ] }`. The page's other figures may stand in the same list.

You choose lines and write words. Codebook reads the rest from the source: the code, what your lines leave out, the levels of detail, the fields of a type, the pieces a learner chooses from. Never type code into a record; the one thing you write yourself is the grammar of a `railroad-diagram`, which Codebook compares with the source.

JavaScript and TypeScript, also in `.vue`, `.svelte` and `.astro` files, are read by a parser. A file with a mistake in its syntax cannot be read, and the refusal says so.

**Words of a text.** `linked-highlighting` and `details-on-demand` have a `text` of a few plain sentences. `words` copies a few words from it, exactly as they stand there and so that they stand there once. Write the text first, so that it reads well with nothing pressed, and choose the words afterwards.

**The piece of code.** Where a record has `code`, it is `path`, `line` and `endLine`, the lines the figure shows. Every other `line` of that record lies in them and needs no `path`.

The examples below are from invented programs. Never copy their paths, lines or words.

## linked-highlighting

A short, dense piece of code beside its explanation. The reader presses words, and the signs they stand for light up; pressing signs lights their words.

- `text`: what the code says in plain sentences, and what each part is good for.
- `code`: at most 200 lines; the shorter, the easier to look back and forth.
- `links`: one or more, each `words` and `pieces`, one or more pieces of the shown lines that mean this, each `line` and `has`. Here `has` may be a single sign, such as `*`. When it stands on the line more than once, add `nth`, counted from the left, or copy more of the line. `inferred` where the signs alone do not say it.
- Link every part of the code the reader has to know; a sign that no word explains is a gap in the text.

```json
{ "id": "ticket-form", "kind": "linked-highlighting", "title": "Which words of a message become a link to a ticket",
  "point": "Only a whole word such as HR-2041, so an ordinary word never turns into a link by chance.",
  "text": "The name of a team comes first, in two capital letters. After a dash come four digits or more, because old tickets have four and new ones five. Nothing may stand before or behind it, or a part number would become a link.",
  "code": { "path": "src/ticket.ts", "line": 6, "endLine": 6 },
  "links": [
    { "words": "two capital letters", "pieces": [{ "line": 6, "has": "[A-Z]{2}" }] },
    { "words": "four digits or more", "pieces": [{ "line": 6, "has": "\\d{4,}" }] },
    { "words": "Nothing may stand before or behind it", "pieces": [{ "line": 6, "has": "^" }, { "line": 6, "has": "$" }] }] }
```

## pseudocode

A function in a few plain steps, each beside the lines it stands for. The reader reads the steps alone or with their lines.

- `code`: the whole function.
- `steps`: one or more in the order of the code, each `line`, `has`, `endLine` when it covers more than one line, and `text`: what happens and what for, for someone who does not know the language. `inferred` where it applies.
- Each line belongs to one step at most. A step for an `if` or a loop names the line of its condition, and what stands inside has a step of its own, or the step covers it whole when that is one thought; Codebook moves a step in as far as its code.
- Codebook marks the lines no step names as **Left out**. Leave out only what the answer does not need, such as a log line. A step is one thought; one for every line only repeats the code.

```json
{ "id": "book-seat", "kind": "pseudocode", "title": "What bookSeat does",
  "point": "The booking is written down before the ticket goes out, so no ticket exists for a seat somebody else has.",
  "code": { "path": "src/seats.ts", "line": 10, "endLine": 19 },
  "steps": [
    { "line": 11, "has": "find(", "text": "Look whether this seat is taken already." },
    { "line": 12, "endLine": 14, "has": "if (taken)", "text": "It is: stop here and say by whom, before anything is written or sent." },
    { "line": 16, "endLine": 17, "has": "insert(", "text": "Write the booking down first, then send the ticket. The other way round, a failed write would leave a ticket without a seat." }] }
```

## details-on-demand

A few sentences that a reader who knows the words reads without stopping. A press on a word opens what it means here, with its lines, below the text.

- `text`: the whole answer in short.
- `details`: one or more, each `words` and a cited line (`path`, `line`, `has`, and `endLine` for up to 40 lines) where the word is code, with `text` when the lines need words, and `inferred` for what they do not show, such as what a browser or a library does.
- Take words a newcomer would ask about, and claims a careful reader would check. Do not repeat the sentence in the detail.

```json
{ "id": "night-sync", "kind": "details-on-demand", "title": "How new prices arrive",
  "point": "Once a night, all together; after a failed night the prices of the day before stay.",
  "text": "Every night a job asks the supplier for a price list and swaps it in as a whole. A list with a gap is thrown away, because an old price is better than none.",
  "details": [
    { "words": "a job", "path": "src/jobs.ts", "line": 5, "has": "schedule('0 2 * * *'", "text": "It runs at two o'clock, when hardly anybody looks at prices.", "inferred": "the scheduler reads the time of the server" },
    { "words": "swaps it in as a whole", "path": "src/prices.ts", "line": 21, "endLine": 24, "has": "transaction(", "text": "The old list goes and the new one comes in one transaction. Somebody who looks at that moment sees one of the two, never half of each." },
    { "words": "A list with a gap", "path": "src/prices.ts", "line": 14, "has": "rows.some(", "text": "One row without a price is enough: it mostly means that the supplier was still writing the list." }] }
```

## variable-level-of-detail

A file or a class at three levels: **Names**, **Main calls** and **All code**. Codebook makes the levels from the structure of the source; you write a sentence for each name that matters.

- **Names** shows the functions, types and, in JavaScript and TypeScript, exported values with your sentences. **Main calls** adds the calls to functions of this file or taken from another one, what a function returns or throws, and the statements these stand in. **All code** shows the rest.
- `code`: a whole file or class, best without its imports, in which at least one function or type begins. For a short one `numbered-callouts` says more. In the other languages Codebook reads functions and types in braces, and `def` and `class` of Python and Ruby.
- `parts`: one or more, each `line`, `has` and `text`: what this function is for. `line` is the first line of a function, a type or an exported value; a refusal lists the lines Codebook found.
- Say why the function is there and who needs it, not what its name says already.

```json
{ "id": "mail-queue", "kind": "variable-level-of-detail", "title": "What the mail queue offers",
  "point": "Others only add a mail and go on; the queue alone decides when it is sent.",
  "code": { "path": "src/mail-queue.ts", "line": 4, "endLine": 26 },
  "parts": [
    { "line": 4, "has": "function addMail", "text": "The one way in. It comes back at once, so a slow mail server never holds up a page." },
    { "line": 11, "has": "function sendNext", "text": "Sends one mail at a time and calls itself until none is left; the server refuses several at once.", "inferred": "a comment of the settings names that limit" },
    { "line": 22, "has": "function putBack", "text": "Keeps a mail that failed, so that it is late instead of lost." }] }
```

## type-expansion

A type with the fields it has in the end. A name in a field's type opens into its own fields, in place.

- `declarations`: one or more cited lines, each the first line of an `interface`, `type`, `class` or `enum` of TypeScript, a `struct` or `enum` of Rust, a `struct`, `class`, `actor` or `enum` of Swift, or a `struct` or `interface` of Go. The first one is shown open. Add one for each type in **another** file that a field leads to; Codebook finds those of the same file itself. Types of any other language are not read, and the refusal says so: take `numbered-callouts` for them.
- A name leads into another file where the source says so: in TypeScript through its import, also a renamed one and one through an `index.ts`; in Rust through the module path of its `use`, also one through a `pub use`; in Go within the folder. In Swift the cited type with that name counts. A type of a library with the same name stays a name.
- Of TypeScript Codebook works out `extends`, `&`, `Omit`, `Pick`, `Partial`, `Required`, `Readonly`, `keyof` and two interfaces of one name, shows where each field comes from and strikes out what was left out. The functions of a class stand in one sentence, and those of a class it extends in another; a base class in another file is cited too, also when it holds functions alone. What it cannot read, such as a type of a library, a condition or `{ [K in Keys]: … }`, stays a name or is named as not read.
- `notes`: optional, each `type`, `field` and `text`: why a field is there or differs. `type` is the name of the opened type whose row it is. `inferred` where it applies.

```json
{ "id": "order-row", "kind": "type-expansion", "title": "What a row of the order list holds",
  "point": "Everything of an order but its card, so a list can never show one by mistake.",
  "declarations": [
    { "path": "src/order-list.ts", "line": 3, "has": "type OrderRow" },
    { "path": "src/order.ts", "line": 1, "has": "interface Order" }],
  "notes": [{ "type": "OrderRow", "field": "total", "text": "A text, not a number: it carries its currency, and nobody adds up rows of two currencies." }] }
```

## faded-worked-example

The same steps at several places of the source. The first place is shown in full; then more and more of the last steps are left to the reader, who chooses the piece and gets the reason at once.

- `steps`: one or more texts: what is done at every place, without the answer.
- `examples`: two or more, each `title` and `lines`, one cited line for each step in the order of the steps, with `why`: why this piece belongs here. `inferred` where it applies.
- The wrong answers are the pieces of the other examples at the same step, so `has` holds the part that differs, and no piece may be right in two examples. Codebook refuses an example whose pieces are the same everywhere.
- Take it for something the reader will do themselves: add a route, a command, a test, a migration. `point` says when one does it, not how.

```json
{ "id": "add-command", "kind": "faded-worked-example", "title": "Adding a command to the bot",
  "point": "Every command is one entry of this list; nothing else has to know of it.",
  "steps": ["Name the word people type", "Say who may use it", "Give the answer"],
  "examples": [
    { "title": "Show the time", "lines": [
      { "path": "src/commands.ts", "line": 4, "has": "word: 'time'", "why": "People type this word, so it is short and says what they want." },
      { "path": "src/commands.ts", "line": 5, "has": "may: everyone", "why": "The time tells nobody anything they must not know." },
      { "path": "src/commands.ts", "line": 6, "has": "answer: () => clock()", "why": "It is the same for everybody, so it takes nothing from the message." }] },
    { "title": "Close a room", "lines": [
      { "path": "src/commands.ts", "line": 9, "has": "word: 'close'", "why": "It names what happens to the room." },
      { "path": "src/commands.ts", "line": 10, "has": "may: owners", "why": "Closing throws the others out, so only the owner may do it." },
      { "path": "src/commands.ts", "line": 11, "has": "answer: ({ room }) => close(room)", "why": "Which room is meant stands only in the message." }] }] }
```

## railroad-diagram

The forms a pattern, a small grammar or a command accepts, as tracks from left to right: what stands on a track is needed, a way around it means that it may be missing, a way back that it may come again. The reader types a text and sees how far it gets.

- `rules`: one or more. The first is the whole form; the others are parts it names. Each has `name`, `is` (its grammar, at most 240 characters), the cited line that defines it, and optionally `text` (what it stands for) and `inferred`.
- For the first rule cite the line with the regular expression that defines the form, where the source has one. Codebook compares both over all texts of one line and refuses tracks that take others, naming the shortest one. Where the line holds several expressions, copy the one that is meant into `has`. Where nothing can prove the tracks, as for a parser written by hand or a file of another language than JavaScript and TypeScript, the first rule needs `inferred`: what in the source takes these forms, such as “the function reads the sign first, then the digits”.
- `samples`: two or more texts of one line, at most 120 characters, with `fits`, `true` or `false`, at least one of each. Take them from the tests or the documents of the source where they stand there. Codebook sends each over the tracks and refuses a rule that answers otherwise.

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
{ "id": "duration-form", "kind": "railroad-diagram", "title": "How --every is written",
  "point": "Every number needs its unit, because a bare 90 could mean seconds or minutes.",
  "rules": [
    { "name": "duration", "is": "part+", "path": "src/duration.rs", "line": 8, "has": "while !rest.is_empty()", "inferred": "the loop takes a number and a unit until nothing is left, and stops with an error at anything else" },
    { "name": "part", "is": "[0-9]+ ('h' | 'm' | 's')", "path": "src/duration.rs", "line": 11, "has": "'h' => 3600", "text": "Any order and any number of them: 30m1h is taken, too." }],
  "samples": [{ "text": "1h30m", "fits": true }, { "text": "90", "fits": false }, { "text": "1h 30m", "fits": false }] }
```

## Before you publish

- Press every word and every button of the staged page. Is what lights up, opens or fills in really what the words say?
- `pseudocode`: read the steps alone. Do they answer the question?
- `variable-level-of-detail`: does somebody who reads only the level **Names** know why each function is there?
- `railroad-diagram`: try three texts of your own, one that ends too early among them, and compare with the source.
