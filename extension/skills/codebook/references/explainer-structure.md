# Codebook: figures of how a project is built

Read this after Codebook's `SKILL.md`; its rules for this kind of request hold here too.

Read `references/explainer-patterns.md` first: how to choose, the slot in the page, the fields every record has (`id`, `kind`, `title`, `point`) and how to cite a line hold here too.

You choose what to show and write the words. Codebook reads the rest from the source: the line a function is called on, the tag a component is drawn by and the props it gets, the version a line names, the number of imports. Never write any of these yourself.

The page's field needs `"version": 3`: `"explainers": { "version": 3, "records": [ … ] }`. The page's other figures may stand in the same list.

## What these kinds share

**A place** is `path`, `line` and `has`, as in every citation: all three or none. Where a kind says that a place may be left out, write `inferred` instead: how you know it, in at most 120 characters. Codebook labels it as reasoning.

**What the code shows.** Codebook follows a name through imports, files that hand it on, classes and objects to the line you cite. A function of a package, of the file itself or of another file that only has the same name is refused. Where the code leaves it open, as for a parameter or what a function gives back, the refusal says so: add `inferred`, and Codebook names the line together with your reason.

- What a call gives back is not what it was handed: after `const stop = subscribe(load)`, `stop()` is no call of `load`. It is one behind a wrapper that is known to pass it on: `memo`, `forwardRef`, `useCallback`, `cache`, `connect`, `observer`, `styled`, `debounce`, `with…` of a package, `load.bind(…)`, or a function of the project whose code gives back one that calls or draws its first argument.
- A name that gets another value later (`cb = other`, `api.load = other`) can mean either one, so it needs a reason. A static member and a member of an instance are two things.

**A row below a row** names the row above it in `in`, by its `id`. The first row has no `in`, and every row stands after the one it names. Codebook puts the rows of one parent into the order of their lines.

**Keep it small.** Name what answers the question and leave the rest out; a tree of everything answers nothing. Codebook says itself how many files a folder holds that you did not name.

The examples below are from an invented project. Never copy their paths, lines or words.

## annotated-file-tree

Folders and files with what each is for. The reader folds a folder.

- `files`: 2 to 40, each `path` and `role` (at most 120 characters), in the order they shall be read. A path that ends with `/` is a folder. Folders between are drawn by themselves; name one only when its role helps.
- A file cites the line that shows its role, or says `inferred`. A folder has no line, so it always says `inferred`.

```json
{ "id": "where-to-read", "kind": "annotated-file-tree", "title": "Where the shelf is made",
  "point": "Begin with page.tsx; it names every other file you need.",
  "files": [
    { "path": "app/shelf/page.tsx", "role": "Reads the word from the address and puts the page together", "line": 5, "has": "function Page" },
    { "path": "ui/", "role": "What a visitor sees", "inferred": "every file here returns elements" },
    { "path": "ui/filter.tsx", "role": "Runs in the browser, because a word is typed there", "line": 1, "has": "use client" },
    { "path": "ui/shelf.tsx", "role": "Asks for the books and lists them", "line": 5, "has": "findBooks(word, page)" },
    { "path": "lib/books.ts", "role": "Turns a word into a question to the database", "line": 7, "has": "await query(" }] }
```

## component-tree

Which component draws which. The reader folds a component and follows a prop from the one that gives it to those that get it.

- `components`: 2 to 30, each `id`, `name`, `in`, the place where it is declared, and optionally `text` (at most 120 characters). A component of a library, such as `Suspense`, has no place.
- `name` is the name in its declaration. Codebook knows the name another file imports it by. A component of a library keeps its whole name: `Dialog.Title`, `Theme.Provider`. A `.vue`, `.svelte` or `.astro` file is one component; cite any line of it and name it as the file, or as the row above writes it.
- `in` names the component whose code draws it, or one whose tag it stands inside. Where neither shows, as for a page in the layout of a framework, say `inferred`.
- `props`: optional, 1 to 6 names of props worth following. Codebook finds who gives each to whom, by the name in the tag, `userID` not for `userId`; only Vue takes `page-size` for `pageSize`. What `{...props}` gives cannot be followed.

```json
{ "id": "shelf-parts", "kind": "component-tree", "title": "What the shelf page draws",
  "point": "The word in the address reaches the list as a prop; no component keeps it.",
  "components": [
    { "id": "layout", "name": "Layout", "path": "app/layout.tsx", "line": 1, "has": "function Layout" },
    { "id": "page", "name": "Page", "in": "layout", "path": "app/shelf/page.tsx", "line": 5, "has": "function Page", "inferred": "Next.js puts a page into the layout above it" },
    { "id": "filter", "name": "Filter", "in": "page", "path": "ui/filter.tsx", "line": 4, "has": "function Filter" },
    { "id": "wait", "name": "Suspense", "in": "page", "text": "Shows the skeleton until the books are there" },
    { "id": "shelf", "name": "Shelf", "in": "wait", "path": "ui/shelf.tsx", "line": 4, "has": "function Shelf" },
    { "id": "cover", "name": "Cover", "in": "shelf", "path": "ui/cover.tsx", "line": 3, "has": "function Cover" }],
  "props": ["word", "book"] }
```

## call-tree

What one call does, function by function. The reader folds a function.

- `calls`: 2 to 30, each `id`, `name`, `in`, the place where it is declared, and optionally `text`: what comes back, or when it is skipped (at most 120 characters). A function of a library has no place; write its name as the code calls it (`pool.query`), with nothing else before the dot.
- `in` names the function whose code calls it. A function that is handed on instead, as `rows.map(toBook)` does, stands there too, and Codebook says so. A line that only compares, types or mentions a name uses nothing. Where a framework calls it, say `inferred`.
- A call can stand in a function inside that code. It counts when the code runs that function itself (`later()`), or hands it to a call, an element or a property: `rows.map(row => load(row))`, `useEffect(() => load())`, `onClick={() => save()}`; Codebook then writes what it is handed to. A function the code only gives back or keeps (`return () => load()`, `return { load: () => … }`) is run by somebody else: make it a row between the two, or say in `inferred` who runs it. The same holds for what a component draws.
- For the order between two files and what each line does, take `code-step-tour`.

```json
{ "id": "books-calls", "kind": "call-tree", "title": "What asking for the books does",
  "point": "One question goes to the database, whatever the word is.",
  "calls": [
    { "id": "shelf", "name": "Shelf", "path": "ui/shelf.tsx", "line": 4, "has": "function Shelf" },
    { "id": "find", "name": "findBooks", "in": "shelf", "path": "lib/books.ts", "line": 6, "has": "function findBooks", "text": "Gives at most 20 books" },
    { "id": "query", "name": "query", "in": "find", "path": "lib/db.ts", "line": 5, "has": "function query" },
    { "id": "pool", "name": "pool.query", "in": "query" },
    { "id": "to-book", "name": "toBook", "in": "find", "path": "lib/books.ts", "line": 14, "has": "function toBook" }] }
```

## stack-diagram

What a project is made with, each part in the box of the place it runs in. The reader presses a part: the arrows at it light up, and its line is shown.

- `places`: 1 to 6 boxes, each `id` and `label` (at most 40 characters): the browser, a server, a container, the developer's machine.
- `parts`: 2 to 20, each `id`, `name`, `in` (the id of its box), the cited line that names it in a manifest or a file of containers, and optionally `role` (at most 40 characters). Codebook reads the version of the piece in `has` from that line, a range as it is written, and whether it is for development only from the list it stands in. A port or a number of a script is no version. Where your name is another than that of the file, both are shown.
- `links`: optional, 1 to 12 arrows, each `from` and `to` (ids of parts), `label` (at most 40 characters), and the line where one uses the other, or `inferred`.

```json
{ "id": "made-with", "kind": "stack-diagram", "title": "What the reading room runs on",
  "point": "One server asks one database; the browser never does.",
  "places": [{ "id": "browser", "label": "Browser" }, { "id": "server", "label": "Server" }, { "id": "box", "label": "Container" }],
  "parts": [
    { "id": "react", "name": "React", "in": "browser", "path": "package.json", "line": 6, "has": "\"react\"" },
    { "id": "next", "name": "Next.js", "in": "server", "path": "package.json", "line": 4, "has": "\"next\"", "role": "Pages and their data" },
    { "id": "db", "name": "PostgreSQL", "in": "box", "path": "compose.yaml", "line": 3, "has": "postgres:17" }],
  "links": [
    { "from": "react", "to": "next", "label": "HTTP", "path": "ui/filter.tsx", "line": 6, "has": "replace(" },
    { "from": "next", "to": "db", "label": "SQL", "path": "lib/db.ts", "line": 6, "has": "pool.query(" }] }
```

## dependency-structure-matrix

How many imports lead from each part of the project to each other one. Codebook reads every import of the code, counts them, and puts the parts into the order in which the fewest lead back; what still leads back closes a circle. The reader presses a number and gets the lines behind it.

- `modules`: 2 to 10, each `label` (at most 24 characters) and `paths`: 1 to 8 folders, which end with `/`, or files. A file belongs to the module with the longest path to it.
- It counts JavaScript and TypeScript, also in Vue, Svelte and Astro files. Tests are left out. Imports it cannot follow to a file are counted and named below the table; then do not write that nothing leads back. For another language take `annotated-file-tree` or a `flow` diagram.
- Run the publisher with `--render-only` and read the figure before you write `point`: the answer is what Codebook counted.

```json
{ "id": "who-imports", "kind": "dependency-structure-matrix", "title": "Which part imports which",
  "point": "Pages use the interface, the interface uses the data; nothing leads back.",
  "modules": [
    { "label": "pages", "paths": ["app/"] },
    { "label": "interface", "paths": ["ui/"] },
    { "label": "data", "paths": ["lib/"] }] }
```

## ui-to-code-map

A sketch of a screen. The reader presses a spot and sees the component and the lines that draw it. Codebook says beside it that it is a sketch from the source and no picture of the running app.

- `areas`: 2 to 14, each `id`, `label` (what a visitor would call the spot, at most 40 characters), the line that draws it, and optionally `endLine` (at most 8 lines), `text` (at most 200 characters) and `inferred`.
- `in` is the id of the area it stands in; areas without it fill the screen. Areas stand below each other in the order of the record; `"beside": true` puts one beside the area before it.
- Cite the line you would change, not the import and not the whole component. An element has to stand there, in a script or in the template of a component; a comment, a style and a block beside the template draw nothing. In any other language Codebook cannot tell, so check it yourself. For a page that is built without elements, say in `inferred` how the line draws it.

```json
{ "id": "shelf-screen", "kind": "ui-to-code-map", "title": "Which line draws what on the shelf",
  "point": "Each book is one Cover; its state is decided there.",
  "areas": [
    { "id": "field", "label": "Search field", "path": "ui/filter.tsx", "line": 6, "has": "<input" },
    { "id": "list", "label": "List of books", "path": "ui/shelf.tsx", "line": 7, "endLine": 11, "has": "<ul>" },
    { "id": "title", "label": "Title", "in": "list", "path": "ui/cover.tsx", "line": 6, "has": "book.title" },
    { "id": "state", "label": "Lent or not", "in": "list", "beside": true, "path": "ui/cover.tsx", "line": 7, "has": "book.isLent", "text": "Change both words here." }] }
```

## semantic-zoom

One thing from far to near: who uses it, what runs, which files, and the code. The reader goes in by pressing the box with the thick border, or takes a level directly.

- `levels`: 3 or 4, each `label` (at most 24 characters) and `boxes`; the last one may hold `code` instead: `path`, `line` and `endLine`, at most 40 lines.
- `boxes`: 1 to 8, each `id`, `label` (at most 40 characters), a place or `inferred`, and optionally `text` (at most 120 characters). Up to four stand in a row with the arrows between neighbours, so write them in the order of the arrows.
- In every level but the last, one box has `"opens": true`: the next level shows it from inside. `code` is of the file that box cites.
- `arrows`: optional, 1 to 10, each `from`, `to`, optionally `label` (at most 40 characters), and a place or `inferred`.

```json
{ "id": "from-far", "kind": "semantic-zoom", "title": "The reading room from far to near",
  "point": "Every visit ends in one question to the database.",
  "levels": [
    { "label": "Use", "boxes": [
        { "id": "visitor", "label": "Visitor", "inferred": "the page asks for no account" },
        { "id": "room", "label": "Reading room", "opens": true, "path": "package.json", "line": 2, "has": "reading-room" }],
      "arrows": [{ "from": "visitor", "to": "room", "label": "looks for a book", "path": "ui/filter.tsx", "line": 6, "has": "?word=" }] },
    { "label": "Running parts", "boxes": [
        { "id": "server", "label": "Next.js server", "opens": true, "path": "lib/books.ts", "line": 6, "has": "findBooks" },
        { "id": "db", "label": "PostgreSQL", "path": "compose.yaml", "line": 3, "has": "postgres:17" }],
      "arrows": [{ "from": "server", "to": "db", "label": "SQL", "path": "lib/db.ts", "line": 6, "has": "pool.query(" }] },
    { "label": "Code", "code": { "path": "lib/books.ts", "line": 6, "endLine": 12 } }] }
```

## Before you publish

- Operate the staged page: press each thing once. Does each answer belong to the question of the figure?
- A refusal that says a line does not call, draw or declare something names what stands there instead: read the function again before you write `inferred`.
