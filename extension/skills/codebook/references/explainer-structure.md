# Codebook: figures of how a project is built

Read this after Codebook's `SKILL.md`; its rules for this kind of request hold here too.

Read `references/explainer-patterns.md` first: how to choose, the slot in the page, the fields every record has (`id`, `kind`, `title`, `point`) and how to cite a line hold here too.

You choose what to show and write the words. Codebook reads the rest from the source: the line a function is called on, the tag a component is drawn by and the props it gets, the version a line names, the number of imports. Never write any of these yourself.

The page's field needs `"version": 3`: `"explainers": { "version": 3, "records": [ … ] }`; a field marked **version 4** needs that number. The page's other figures may stand in the same list.

## What these kinds share

**A place** is `path`, `line` and `has`, as in every citation: all three or none. Where a kind says that a place may be left out, write `inferred` instead: how you know it. Codebook labels it as reasoning.

**What the code shows.** Codebook follows a name through imports, files that hand it on, classes and objects to the line you cite. A function of a package, of the file itself or of another file that only has the same name is refused. Where the code leaves it open, as for a parameter or what a function gives back, the refusal says so: add `inferred`, and Codebook names the line together with your reason.

- What a call gives back is not what it was handed: after `const stop = subscribe(load)`, `stop()` is no call of `load`. It is one behind a wrapper that is known to pass it on: `memo`, `forwardRef`, `useCallback`, `cache`, `connect`, `observer`, `styled`, `debounce`, `with…` of a package, `load.bind(…)`, or a function of the project whose code gives back one that calls or draws its first argument.
- A name that gets another value later (`cb = other`, `api.load = other`) can mean either one, so it needs a reason. A static member and a member of an instance are two things.

**A row below a row** names the row above it in `in`, by its `id`. The first row has no `in`, and every row stands after the one it names. Codebook puts the rows of one parent into the order of their lines.

**Name what answers the question** and leave the rest out; a tree of everything answers nothing. Codebook says itself how many files a folder holds that you did not name. A `role` or a `text` says what would be missing without this part, or why it is a part of its own; its name says already what it is called.

The examples below are from invented programs. Never copy their paths, lines or words.

## annotated-file-tree
Folders and files with what each is for. The reader folds a folder.

- `files`: each `path` and `role`, in the order they shall be read. A path that ends with `/` is a folder. Folders between are drawn by themselves; name one only when its role helps.
- A file may cite the line that shows its role (`line`, `has`). A folder has no lines: where a README, a manifest or any other indexed file tells its role, cite that line in `source` (**version 4**), with `path`, `line` and `has`. A file may have a `source`, too.
- Where nothing in the project tells the role, write it from what you have read. Codebook says once, below the tree, for which entries no line is cited. `inferred` is for a reason the reader should see.

```json
{ "id": "where-to-read", "kind": "annotated-file-tree", "title": "Where to begin in the tide command",
  "point": "Begin with curve.rs: everything else brings it numbers or prints what it gives.",
  "files": [
    { "path": "src/curve.rs", "role": "The reason for this program: the height of the water between two published times", "line": 5, "has": "fn height_at" },
    { "path": "src/main.rs", "role": "Turns what was typed into a harbour and a day, and does no calculation itself", "line": 6, "has": "fn main" },
    { "path": "src/print/", "role": "Every way to show a result. The look changes here and nowhere else" },
    { "path": "stations/", "role": "One file for each harbour, so a new harbour needs no new code", "source": { "path": "README.md", "line": 7, "has": "one file for each harbour" } }] }
```

## component-tree
Which component draws which. The reader folds a component and follows a prop from the one that gives it to those that get it.

- `components`: two or more, each `id`, `name`, `in`, the place where it is declared, and optionally `text`. A component of a library, such as `Suspense`, has no place.
- `name` is the name in its declaration. Codebook knows the name another file imports it by. A component of a library keeps its whole name: `Dialog.Title`, `Theme.Provider`. A `.vue`, `.svelte` or `.astro` file is one component; cite any line of it and name it as the file, or as the row above writes it.
- `in` names the component whose code draws it, or one whose tag it stands inside. Where neither shows, as for a page in the layout of a framework, say `inferred`.
- `props`: optional, the names of props worth following. Codebook finds who gives each to whom, by the name in the tag, `userID` not for `userId`; only Vue takes `page-size` for `pageSize`. What `{...props}` gives cannot be followed.

```json
{ "id": "board-parts", "kind": "component-tree", "title": "How the departure board knows the time",
  "point": "One clock serves the whole board and is handed down, so all rows count down in the same moment.",
  "components": [
    { "id": "board", "name": "Board", "path": "board/Board.tsx", "line": 4, "has": "function Board", "text": "The only one that reads the clock" },
    { "id": "row", "name": "Row", "in": "board", "path": "board/Row.tsx", "line": 3, "has": "function Row", "text": "Does not look at the time; it only hands it on" },
    { "id": "countdown", "name": "Countdown", "in": "row", "path": "board/Countdown.tsx", "line": 1, "has": "function Countdown", "text": "Works out the minutes that are left" }],
  "props": ["now"] }
```

## call-tree
What one call does, function by function. The reader folds a function.

- `calls`: two or more, each `id`, `name`, `in`, the place where it is declared, and optionally `text`: what it is there for, what comes back, or when it is skipped. A function of a library has no place; write its name as the code calls it (`pool.query`), with nothing else before the dot.
- `in` names the function whose code calls it. A function that is handed on instead, as `rows.map(toLine)` does, stands there too, and Codebook says so. A line that only compares, types or mentions a name uses nothing. Where a framework calls it, say `inferred`.
- A call can stand in a function inside that code. It counts when the code runs that function itself (`later()`), or hands it to a call, an element or a property: `rows.map(row => load(row))`, `useEffect(() => load())`, `onClick={() => save()}`; Codebook then writes what it is handed to. A function the code only gives back or keeps (`return () => load()`, `return { load: () => … }`) is run by somebody else: make it a row between the two, or say in `inferred` who runs it. The same holds for what a component draws.
- For the order between two files and what each line does, take `code-step-tour`.

```json
{ "id": "parcel-calls", "kind": "call-tree", "title": "What happens when somebody looks up a parcel",
  "point": "Most visits never reach the carrier: an answer is used again for ten minutes.",
  "calls": [
    { "id": "show", "name": "show", "path": "src/Controller/ParcelController.php", "line": 9, "has": "function show" },
    { "id": "latest", "name": "latestScan", "in": "show", "path": "src/Tracking/Tracker.php", "line": 9, "has": "function latestScan", "text": "Gives the kept answer while it is young enough, because the carrier blocks whoever asks too often" },
    { "id": "ask", "name": "askCarrier", "in": "latest", "path": "src/Tracking/Tracker.php", "line": 18, "has": "function askCarrier", "text": "Runs only when no young answer is kept; this is the slow part of a visit" }] }
```

## stack-diagram
What a project is made with, each part in the box of the place it runs in. The reader presses a part: the arrows at it light up, and its line is shown.

- `places`: one or more boxes, each `id` and `label` (at most 40 characters): the browser, a server, a container, the developer's machine.
- `parts`: each `id`, `name`, `in` (the id of its box), the cited line that names it in a manifest or a file of containers, and optionally `role`. Codebook reads the version of the piece in `has` from that line, a range as it is written, and says “listed for development” when it stands in such a list. That says nothing about where it runs: what a bundler builds in, a framework among them, often stands there; `role` tells what it does. A port or a number of a script is no version. Where your name is another than that of the file, both are shown.
- `links`: optional arrows, each `from` and `to` (ids of parts), `label` (at most 40 characters), and the line where one uses the other, or `inferred`.

```json
{ "id": "made-with", "kind": "stack-diagram", "title": "What the photo previews run on",
  "point": "The web server and the worker never talk to each other. The queue between them lets one restart without the other.",
  "places": [{ "id": "web", "label": "Web server" }, { "id": "box", "label": "Container" }, { "id": "worker", "label": "Worker" }],
  "parts": [
    { "id": "flask", "name": "Flask", "in": "web", "path": "pyproject.toml", "line": 4, "has": "flask", "role": "Takes the photo and answers at once" },
    { "id": "redis", "name": "Redis", "in": "box", "path": "compose.yaml", "line": 3, "has": "redis:8", "role": "Keeps the jobs while nobody works on them" },
    { "id": "pillow", "name": "Pillow", "in": "worker", "path": "pyproject.toml", "line": 5, "has": "pillow", "role": "Makes the preview, the slow part" }],
  "links": [
    { "from": "flask", "to": "redis", "label": "leaves a job", "path": "web/upload.py", "line": 8, "has": "queue.add(" },
    { "from": "pillow", "to": "redis", "label": "asks for the next one", "path": "jobs/worker.py", "line": 7, "has": "queue.take()" }] }
```

## dependency-structure-matrix
How many imports lead from each part of the project to each other one. Codebook reads every import of the code, counts them, and puts the parts into the order in which the fewest lead back; what still leads back closes a circle. The reader presses a number and gets the lines behind it.

- `modules`: 2 to 40, each `label` and `paths`: folders, which end with `/`, or files. A file belongs to the module with the longest path to it.
- It counts JavaScript and TypeScript, also in Vue, Svelte and Astro files. Tests are left out. Imports it cannot follow to a file are counted and named below the table; then do not write that nothing leads back. For another language take `annotated-file-tree` or a `flow` diagram.
- Run the publisher with `--render-only` and read the figure before you write `point`: the answer is what Codebook counted.

```json
{ "id": "who-imports", "kind": "dependency-structure-matrix", "title": "What a new output format may touch",
  "point": "The core knows no format, so one can be added or taken out without a change there.",
  "modules": [
    { "label": "command", "paths": ["lib/command/"] },
    { "label": "formats", "paths": ["lib/formats/"] },
    { "label": "core", "paths": ["lib/core/"] }] }
```

## ui-to-code-map
A sketch of a screen. The reader presses a spot and sees the component and the lines that draw it. Codebook says beside it that it is a sketch from the source and no picture of the running app.

- `areas`: each `id`, `label` (what a visitor would call the spot, at most 40 characters), the line that draws it, and optionally `endLine` (at most 40 lines), `text` (what somebody who wants to change it has to know) and `inferred`.
- `in` is the id of the area it stands in; areas without it fill the screen. Areas stand below each other in the order of the record; `"beside": true` puts one beside the area before it.
- Cite the line you would change, not the import and not the whole component. An element has to stand there, in a script or in the template of a component; a comment, a style and a block beside the template draw nothing. In any other language Codebook cannot tell, so check it yourself. For a page that is built without elements, say in `inferred` how the line draws it.

```json
{ "id": "board-screen", "kind": "ui-to-code-map", "title": "Where to change what the departure board shows",
  "point": "A row decides what stands in it, but the words for the time come from Countdown.",
  "areas": [
    { "id": "board", "label": "The board", "path": "board/Board.tsx", "line": 7, "endLine": 9, "has": "<ol>" },
    { "id": "goal", "label": "Where the train goes", "in": "board", "path": "board/Row.tsx", "line": 6, "has": "train.goal" },
    { "id": "wait", "label": "Minutes left", "in": "board", "beside": true, "path": "board/Countdown.tsx", "line": 3, "has": "<time>", "text": "Below one minute it reads “now”: a zero would look as if the train had left." }] }
```

## semantic-zoom
One thing from far to near: who uses it, what runs, which files, and the code. The reader goes in by pressing the box with the thick border, or takes a level directly.

- `levels`: two or more, each `label` (at most 40 characters) and `boxes`; the last one may hold `code` instead: `path`, `line` and `endLine`, at most 200 lines.
- `boxes`: each `id`, `label` (at most 40 characters), a place or `inferred`, and optionally `text`. Up to four stand in a row with the arrows between neighbours, so write them in the order of the arrows.
- In every level but the last, one box has `"opens": true`: the next level shows it from inside. `code` is of the file that box cites.
- `arrows`: optional, each `from`, `to`, optionally `label` (at most 40 characters), and a place or `inferred`.

```json
{ "id": "from-far", "kind": "semantic-zoom", "title": "The tide command from far to near",
  "point": "The published times are given; what this program adds is the water between them.",
  "levels": [
    { "label": "Use", "boxes": [
        { "id": "walker", "label": "Somebody at the coast", "inferred": "the command asks for a harbour and a day, and nothing else" },
        { "id": "tide", "label": "tide", "opens": true, "path": "Cargo.toml", "line": 2, "has": "name = \"tide\"" }],
      "arrows": [{ "from": "walker", "to": "tide", "label": "asks for one day", "path": "README.md", "line": 3, "has": "tide brest tomorrow" }] },
    { "label": "Files", "boxes": [
        { "id": "main", "label": "main.rs", "path": "src/main.rs", "line": 6, "has": "fn main", "text": "Finds the published times of that day" },
        { "id": "curve", "label": "curve.rs", "opens": true, "path": "src/curve.rs", "line": 5, "has": "fn height_at", "text": "Fills the hours between them" }],
      "arrows": [{ "from": "main", "to": "curve", "label": "asks for each hour", "path": "src/main.rs", "line": 10, "has": "height_at(" }] },
    { "label": "Code", "code": { "path": "src/curve.rs", "line": 4, "endLine": 11 } }] }
```

## Before you publish

- Operate the staged page: press each thing once. Does each answer belong to the question of the figure?
- A refusal that says a line does not call, draw or declare something names what stands there instead: read the function again before you write `inferred`.
