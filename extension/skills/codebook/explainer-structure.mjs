/**
 * The family of Explainer Patterns that show how a project is built: Annotated File Tree, Component Tree, Call Tree, Stack Diagram, Dependency Structure Matrix, UI → Code Map and Semantic Zoom.
 *
 * A record says what to show and why; what the source tells, Codebook reads itself: where a function is called and a component is drawn, which props go to it, which version a line names, and every number of the matrix.
 * What the source does not show is labelled as reasoning: an item says why in `inferred`, and a file tree names the roles without a line.
 * All seven are operated by two things: a row with rows below it folds, and something chosen lights what belongs to it and shows its panel.
 * Listed in `explainer-families.mjs`.
 */
import { ANY_NUMBER, checkCitation, checkDistinctIds, checkPlace, checkRange, CITED_FIELDS, CODE_LIMITS, codeAround, drawnEnd, elementWith, excerptOf, holdsParts, identifier, INFERRED_FIELD, isCited, isCounted, lineNumber, listForm, listOf, marked, newerField, objectOf, optional, pageScriptOf, PLACE_FIELDS, placeLink, reasoningOf, TEXT_LIMITS, textOf, toButton, wrappable } from './explainer-kit.mjs';

const element = elementWith(['ul'], ['aria-expanded', 'data-fold', 'data-lit']);

/**
 * Bounds of this family. Trees, sketches and levels have none of their own: the elements of a page end them.
 * - `modules`: the parts of a matrix, which has a cell for each two of them. Forty make 1,600 cells, about what a page holds beside the lines behind them. A record with more is refused with this number; folders that belong together are one part then.
 * - `tried`: the parts of a matrix of which every order is tried ({@link fewestBackOrder}). Each further one doubles the time; twelve take a moment, twenty-four would take minutes. Of a larger circle the figure says that a better order may exist ({@link orderOf}).
 * - `listed`, `few`, `many`: the imports listed for a pressed cell, and the fewer ones in a matrix with so `many` cells to press, which else would fill the page. The figure counts the rest.
 * - `missing`: the places named of what a matrix could not follow; the figure counts them all.
 * - `chained`: the boxes that stand in one row with their arrows between them; more of them stand in a grid with the arrows in words.
 */
const LIMITS = { modules: 40, tried: 12, listed: 6, few: 2, many: 60, missing: 3, chained: 4 };
/** The characters of a name that stands in a box or beside an arrow, where a longer one would run over its neighbour. */
const LABEL = 40;

// ---- What several kinds share ----

/** Joins names for a sentence. @example listedAs(['a', 'b', 'c']) // => 'a, b and c' */
const listedAs = names => names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
/** Names a number of things. @example countOf(1, 'import') // => '1 import' */
const countOf = (count, noun) => `${count} ${noun}${count === 1 ? '' : 's'}`;
/** The numbers of the choices that light a part, as the page script reads them. Called by the drawings. @example litBy([0, 2]) // => { 'data-lit': '0 2', class: 'xp-lit' } */
const litBy = (choices, name = '') => ({ class: [name, choices.includes(0) && 'xp-lit'].filter(Boolean).join(' ') || undefined, 'data-lit': choices.join(' ') || undefined });
/** Draws what is shown for one choice; only the first is seen without the script. Its first element is what the script says. Called by the drawings. @example panelOf(0, element('p', {}, 'Next.js')) */
const panelOf = (index, ...children) => element('div', { class: 'xp-panel', 'data-panel': index, hidden: index > 0 || undefined }, children);
/** Draws a text that the script makes a button. Called by the drawings. @example pressOf(1, 'Next.js') */
const pressOf = (index, ...children) => element('span', { class: 'xp-press', 'data-press': true, 'data-go': index }, children);
/** Draws a line of small words below a figure. @example noteOf('Tests are left out.') */
const noteOf = (...children) => element('p', { class: 'xp-hint' }, children);

// ---- Rows below rows ----

/**
 * Draws a tree of rows, each with a button that folds what stands below it.
 * Called by the drawings of the three trees.
 * @param rows - Each with `line` (its drawn row), `lit` (the choices that light it), `name` (for the button) and `rows` below it.
 * @returns The list.
 * @example treeOf([{ name: 'Page', line: 'Page', rows: [] }])
 */
const treeOf = rows => element('ul', { class: 'xp-tree' }, rows.map(row => element('li', {},
  element('div', litBy(row.lit ?? [], 'xp-branch'),
    row.rows.length ? element('span', { class: 'xp-fold', 'data-control': true, hidden: true }, element('button', { type: 'button', 'data-fold': true, 'aria-expanded': 'true' }, element('span', { class: 'sr-only' }, `Rows below ${row.name}`))) : undefined,
    element('div', {}, row.line)),
  row.rows.length ? treeOf(row.rows) : undefined)));

// ---- Annotated File Tree ----

/** Whether a path of a record names a folder. @example isFolder('src/ui/') // => true */
const isFolder = path => path.endsWith('/');
/** Checks the files of a tree: each is indexed and stands once, and a line that is cited for a role holds. Called for the records of this kind. @example checkFileTree({ files: [{ path: 'src/no.ts', role: 'x' }] }, read, report) */
function checkFileTree({ files }, read, report) {
  const seen = new Set();
  files.forEach((file, index) => {
    const place = `files[${index}]`;
    if (seen.has(file.path)) report.add(`${place}.path`, `“${excerptOf(file.path)}” stands twice.`);
    seen.add(file.path);
    checkFile(file, place, read, report);
  });
}
/** Checks one file or folder of a tree. Its role may be shown by a line of the file itself, or by one of any indexed file, such as a README that describes a folder; the figure says which roles have none ({@link drawUnproven}). Called by {@link checkFileTree}. @example checkFile({ path: 'src/ui/', role: 'What is seen', line: 3 }, 'files[0]', read, report) // notes "files[0]: is a folder, …" */
function checkFile(file, place, read, report) {
  const { path, source } = file, hasLine = file.line !== undefined || file.has !== undefined;
  if (isFolder(path)) {
    if (!read.paths.some(held => held.startsWith(path))) report.add(`${place}.path`, `no file of the source index stands in “${excerptOf(path)}”.`);
    if (hasLine) report.add(place, 'is a folder, which has no lines; cite the line of a file that tells its role in “source”, and leave “line” and “has” out.');
  } else if (!read.paths.includes(path)) report.add(`${place}.path`, `“${excerptOf(path)}” is no file of the source index (includedSources); a folder ends with “/”.`);
  // Its path names it; only a line or what it holds makes a citation of it.
  else if (hasLine) checkPlace(file, place, read, report);
  if (source) checkCitation(source, `${place}.source`, read, report);
}
/** Puts a file into the folders of a tree, each made when it is first met. Called by {@link foldersOf}. @example addFile({ rows: [] }, { path: 'src/a.ts' }) // the tree holds src/ with a.ts in it */
function addFile(root, file) {
  const parts = file.path.match(/[^/]+\/?/g);
  let folder = root;
  parts.forEach((name, index) => {
    const path = parts.slice(0, index + 1).join('');
    let row = folder.rows.find(known => known.path === path);
    if (!row) folder.rows.push(row = { name, path, rows: [] });
    folder = row;
  });
  folder.file = file;
}
/** Joins a folder without a role of its own with the only folder in it, so `src/app/api/` is one row; a folder that holds more than that one stays a row, which says how much. Called by {@link foldersOf}. @example joined({ name: 'src/', path: 'src/', rows: [{ name: 'app/', path: 'src/app/', rows: [] }] }, ['src/app/a.ts']).name // => 'src/app/' */
function joined(row, paths) {
  const rows = row.rows.map(below => joined(below, paths)), [only] = rows;
  if (rows.length !== 1 || row.file || !isFolder(row.path) || !isFolder(only.path) || leftOutOf({ path: row.path, rows }, paths)) return { ...row, rows };
  return { ...only, name: `${row.name}${only.name}` };
}
/** The folders and files of a tree in the order the record names them. Called by {@link drawFileTree}. @example foldersOf([{ path: 'src/a.ts' }, { path: 'src/b.ts' }], paths)[0].rows.length // => 2 */
function foldersOf(files, paths) {
  const root = { rows: [] };
  for (const file of files) addFile(root, file);
  return root.rows.map(row => joined(row, paths));
}
/** The number of indexed files a folder holds that no row below it stands for. Called by {@link drawFileTree} and {@link joined}. @example leftOutOf({ path: 'src/', rows: [{ path: 'src/a.ts' }] }, ['src/a.ts', 'src/b.ts']) // => 1 */
const leftOutOf = ({ path, rows }, paths) => paths.filter(held => held.startsWith(path) && !rows.some(row => held === row.path || (isFolder(row.path) && held.startsWith(row.path)))).length;
/** Names once, for the whole figure, the roles for which no line is cited and that give no reason of their own. Codebook knows no more of them, so the sentence says neither where the author has a role from nor that the code is silent on it. Called by {@link drawFileTree}. @returns The sentence, or undefined when every role has its line or its reason. @example drawUnproven([{ path: 'ui/', role: 'What is seen' }]) // draws "Reasoning The role of ui/ is told without a line that shows it." */
function drawUnproven(files) {
  const unproven = files.filter(({ line, source, inferred }) => [line, source, inferred].every(proof => proof === undefined));
  if (!unproven.length) return undefined;
  const sentence = unproven.length === 1 ? `The role of ${unproven[0].path} is told without a line that shows it.` : `${unproven.length === files.length ? 'These roles' : `The roles of ${listedAs(unproven.map(({ path }) => path))}`} are told without a line that shows them.`;
  return noteOf(element('b', {}, 'Reasoning'), ` ${sentence}`);
}
/** Draws an Annotated File Tree: folders with their files, each with its role, and how many files a folder holds that are not named. Called for its records. @example drawFileTree(record, read) */
function drawFileTree({ files }, read) {
  const rowOf = row => {
    const { name, path, file, rows } = row, others = isFolder(path) ? leftOutOf(row, read.paths) : 0;
    const label = element('code', { class: 'xp-label' }, isFolder(path) ? wrappable(name) : placeLink(read, { path, line: file.line ?? 1 }, wrappable(name)));
    const count = others ? element('span', { class: 'xp-use' }, ` ${countOf(others, rows.length ? 'more file' : 'file')}`) : undefined;
    return { name, rows: rows.map(rowOf), line: [label, count, file && [' ', element('span', {}, file.role), file.source && element('span', { class: 'xp-use' }, ' ', placeLink(read, file.source)), reasoningOf(file)].filter(Boolean)] };
  };
  const rows = foldersOf(files, read.paths);
  const hasCounts = some => some.some(row => isFolder(row.path) && (leftOutOf(row, read.paths) > 0 || hasCounts(row.rows)));
  return [treeOf(rows.map(rowOf)), drawUnproven(files), hasCounts(rows) ? noteOf('The numbers count the files this Wiki has read, so a folder can hold more, such as pictures.') : undefined];
}

// ---- Component Tree and Call Tree: rows of code, each found in the code of the row above it ----

/** The lists of a `package.json` that name packages. */
const PACKAGE_LISTS = ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies'];
/** The packages a manifest names: its own, and those it lists. Called by {@link indexedOf}. @example packagesIn(['{ "name": "desk", "dependencies": { "react": "19" } }']) // => { name: 'desk', listed: ['react'] } */
function packagesIn(lines) {
  let manifest;
  try { manifest = JSON.parse(lines.join('\n')) ?? {}; } catch { return { listed: [] }; }
  return { name: typeof manifest.name === 'string' ? manifest.name : undefined, listed: PACKAGE_LISTS.flatMap(list => Object.keys(manifest[list] ?? {})) };
}
/** The files and packages of the project, as an import is followed in them. The names of packages stand in the `package.json` files the figure reads ({@link manifestsOf}). Called by {@link projectOf} and the matrix. @example indexedOf(read).paths.has('src/a.ts') // => true */
export function indexedOf(read) {
  const manifests = manifestsOf(read.paths).flatMap(path => {
    const source = read.sourceOf(path);
    return source ? [{ ...packagesIn(source.raw), folder: path.replace(/\/?package\.json$/, '') }] : [];
  });
  return {
    paths: new Map(read.paths.map(path => [path, path])), packages: new Map(manifests.filter(({ name }) => name !== undefined).map(({ name, folder }) => [name, folder])),
    // Without a manifest nobody can tell a package from a folder of the project.
    dependencies: manifests.length ? new Set(manifests.flatMap(({ listed }) => listed)) : undefined,
  };
}
/** The manifests of the packages of a workspace. Called by {@link indexedOf} and as the files a kind reads. @example manifestsOf(['package.json', 'src/a.ts']) // => ['package.json'] */
export const manifestsOf = paths => paths.filter(path => /(?:^|\/)package\.json$/.test(path));
/** The project as names are followed in it. Called by {@link rowsOf}. @example projectOf(read).sourceOf('src/a.ts') */
const projectOf = read => ({ sourceOf: read.sourceOf, indexed: indexedOf(read) });
/** The code a row cites, or undefined for a row without a line and for one whose line declares it not. Called by {@link rowsOf}. @example partOfRow({ name: 'save', path: 'a.ts', line: 3, has: 'save' }, read) // => { path: 'a.ts', line: 3, endLine: 9, … } */
const partOfRow = (row, read) => isCited(row) ? read.sourceOf(row.path)?.partAt(row.line, row.name) : undefined;
/**
 * Finds what joins a row with the one above it: in the code of that row, or, for a component, inside its tag in the code of a row further up.
 * Called by {@link rowsOf}.
 * @param order - What the kind looks for first: `called`, `drawn`, `handed on`.
 * @returns The use with the row whose code holds it (`by`): one the code shows, or else one that only has the name. Undefined when nothing of that name stands there.
 */
function useOf({ row, part }, above, order, project) {
  const sought = { name: row.name, part };
  // Only a tag stands inside another one: a call is looked for in the row above alone.
  const reached = above.slice(0, order[0] === 'drawn' ? undefined : 1).filter(by => by.part);
  const uses = reached.flatMap(by => {
    const use = project.sourceOf(by.part.path).useIn(by.part, sought, { project, order, holder: by === above[0] ? undefined : { name: above[0].row.name, part: above[0].part } });
    return use ? [{ ...use, path: by.part.path, by }] : [];
  });
  return uses.find(({ isSure }) => isSure) ?? uses.find(({ other }) => other === undefined) ?? uses[0];
}
/** Whether a figure may say on which line a row is used: the code shows it, or its name fits and the author says how the rest is known. Called by {@link rowsOf}. @example isShown({ isSure: false }, { inferred: 'the store is the one of page.ts' }) // => true */
const isShown = (use, { inferred }) => use !== undefined && (use.isSure || (inferred !== undefined && use.other === undefined));
/**
 * Reads the rows of a tree of code: how far each reaches, and which line joins it with the row above it. Rows below one row follow the order of these lines; those no line shows come last.
 * Called by the check and by the drawing of a Component Tree and a Call Tree, and for the files they read ({@link filesOfRows}).
 * @param items - The rows of the record, each below the one its `in` names.
 * @param order - What the kind looks for first ({@link useOf}).
 * @returns The first row with the others below it: `row`, `index`, `part`, `use`, `rows`, and `found`, a use that shows not enough.
 * @example rowsOf([{ id: 'a', … }, { id: 'b', in: 'a', … }], CALLS, read)[0].rows[0].use // => { path: 'a.ts', line: 7, … }
 */
function rowsOf(items, order, read) {
  const project = projectOf(read), known = new Map();
  items.forEach((row, index) => {
    const parent = known.get(row.in), entry = entryOf(row, index, parent, { order, read, project });
    known.set(row.id, entry);
    parent?.rows.push(entry);
  });
  for (const { rows } of known.values()) rows.sort(compareRows);
  return [...known.values()];
}
/** The line a row is used on; a row no line shows comes after all others. Called by {@link compareRows}. @example lineOfUse({ use: { line: 7 } }) // => 7 */
const lineOfUse = ({ use }) => use?.line ?? Number.MAX_SAFE_INTEGER;
/** Reads one row of a tree with what joins it with the row above. Called by {@link rowsOf}. @example entryOf(row, 1, parent, { order: CALLS, read, project }).use // => { path: 'a.ts', line: 7, … } */
function entryOf(row, index, parent, { order, read, project }) {
  const above = parent ? [parent, ...parent.above] : [], part = partOfRow(row, read), found = useOf({ row, part }, above, order, project);
  return { row, index, above, part, found, use: isShown(found, row) ? found : undefined, rows: [] };
}
/** Puts the rows below one row into the order of the lines they are used on, and those of one line into that of the record. Called by {@link rowsOf}. */
const compareRows = (one, other) => lineOfUse(one) - lineOfUse(other) || one.index - other.index;
/** What a Call Tree looks for first, and what a Component Tree does. */
const CALLS = ['called', 'drawn', 'handed on'], ELEMENTS = ['drawn', 'called', 'handed on'];
/** The files the rows of a tree need beyond those they cite: the manifests, and each file a name is followed through. A file that is not read yet is asked for; its own imports ask for the next one. Used in {@link STRUCTURE_KINDS}. @example filesOfRows('calls', CALLS)(record, paths, sourceOf) // => ['package.json', 'src/index.ts'] */
const filesOfRows = (field, order) => (record, paths, sourceOf) => {
  const indexed = new Set(paths), asked = new Set(manifestsOf(paths));
  rowsOf(record[field], order, { paths, sourceOf: path => { if (indexed.has(path)) asked.add(path); return sourceOf(path); } });
  return [...asked];
};
/** Checks that the rows of a tree hang together: one stands on top, and each other one stands below a row before it. Called by {@link checkRows}. @returns Whether they do. */
function areJoined(items, field, report) {
  const before = report.problems.length, ids = new Set();
  checkDistinctIds(items, field, report);
  items.forEach((row, index) => {
    if (index === 0 && row.in !== undefined) report.add(`${field}[0].in`, 'must be left out: the first row stands on top.');
    if (index > 0 && !ids.has(row.in)) report.add(`${field}[${index}].in`, row.in === undefined ? 'is missing; only the first row stands on top.' : `“${row.in}” is no id of a row before it.`);
    ids.add(row.id);
  });
  return report.problems.length === before;
}
/**
 * Checks a tree of code: each cited line declares what its row names, and a line of the row above calls, draws or hands on each row, or `inferred` says how it comes there.
 * Called by the checks of a Component Tree and a Call Tree.
 * @param words - `order` ({@link useOf}), and `does`: what the row above does not do, for the refusal.
 * @returns The rows, or undefined when something is wrong.
 */
function checkRows(items, field, { order, does }, read, report) {
  const before = report.problems.length, isWhole = areJoined(items, field, report);
  items.forEach((row, index) => { checkPlace(row, `${field}[${index}]`, read, report, false); });
  if (!isWhole || report.problems.length > before) return undefined;
  const rows = rowsOf(items, order, read);
  for (const entry of rows) checkRow(entry, `${field}[${entry.index}]`, does, read, report);
  return report.problems.length > before ? undefined : rows;
}
/** Checks one row of a tree of code against the source: first what it declares, then how it comes below the row above. Called by {@link checkRows}. @example checkRow(entry, 'calls[1]', 'calls', read, report) // notes "calls[1].in: no line of “save” (src/a.ts:3–9) calls “load”. …" */
function checkRow(entry, place, does, read, report) {
  const undeclared = declarationProblemOf(entry, read);
  if (undeclared) report.add(`${place}.line`, undeclared);
  const { row, use, above: [parent] } = entry;
  // Nothing can be found in the code of a row that is wrong itself; its own sentence says so.
  if (!parent || use || row.inferred !== undefined || declarationProblemOf(parent, read)) return;
  report.add(`${place}.in`, unshownOf(entry, does, read));
}
/** Whether the code a row cites cannot be read. Called by the functions below. @example isUnread({ path: 'a.ts', … }, read) // => false */
const isUnread = (row, read) => isCited(row) && read.sourceOf(row.path).isUnread();
/** Says why a line does not declare what its row names. Called by {@link checkRow}. @returns The sentence, or undefined for a row that holds. @example declarationProblemOf(entry, read) // => 'src/a.ts:3 does not declare “load”. Cite the line that does.' */
function declarationProblemOf(entry, read) {
  const { row, part } = entry;
  if (!isCited(row)) return undefined;
  if (isUnread(row, read)) return row.inferred === undefined ? `${row.path} cannot be read as a script, so Codebook cannot tell what it declares. Say in “inferred” how you know it.` : undefined;
  if (!part) return `${row.path}:${row.line} does not declare “${row.name}”. Cite the line that does.`;
  return part.isNameless ? nameProblemOf(entry, read) : undefined;
}
/** Says that a row gives another name than the file or the row above it to what has none of its own: a component that is a whole file, or `export default () => …`. Called by {@link declarationProblemOf}. @example nameProblemOf(entry, read) // => 'ui/hero.tsx:1 declares no “Zebra”. …' */
function nameProblemOf({ row, part, use, above }, read) {
  if (use?.writtenAs === row.name || read.sourceOf(row.path).isNamed(row.name)) return undefined;
  const what = part.isWholeFile ? 'The whole file is one component; name it as the file is named' : 'What stands there has no name; use that of the file';
  const used = use ? `: “${use.writtenAs}”` : '';
  return `${row.path}:${row.line} declares no “${row.name}”. ${what}${above.length ? `, or as the row above writes it${used}` : ''}.`;
}
/** Says that no line shows how a row comes below the one above it, and what stands there instead. Called by {@link checkRow}. @example unshownOf(entry, 'calls', read) // => 'no line of “open” (a.ts:3–6) calls “load” of b.ts; line 4 calls the one of c.ts. …' */
function unshownOf({ row, found, above: [parent] }, does, read) {
  const name = `“${row.name}”${isCited(row) ? ` of ${row.path}` : ''}`, way = 'Name the row whose code does, or say in “inferred” how it comes there.';
  if (isUnread(parent.row, read)) return `the code of “${parent.row.name}” (${parent.row.path}) cannot be read, so no line shows how ${name} comes there. Say it in “inferred”.`;
  if (!found) return `no line of “${parent.row.name}”${placeNameOf(parent.part)} ${does} “${row.name}”. ${way}`;
  const verb = VERBS[found.how];
  if (found.other !== undefined) return `no line of “${parent.row.name}”${placeNameOf(parent.part)} ${does} ${name}; line ${found.line} ${verb} ${found.other}. ${way}`;
  if (found.isNamed) return innerProblemOf(found, { verb, name, above: parent.row.name });
  return `${found.path}:${found.line} ${verb} “${found.writtenAs}”, and the code does not show that this is ${name}. If it is, say in “inferred” how you know it.`;
}
/** Says that a line uses a row in a function the row above only makes, so somebody else runs it. Called by {@link unshownOf}. @example innerProblemOf({ path: 'a.ts', line: 3, inner: { name: 'later' } }, { verb: 'calls', name: '“load” of b.ts', above: 'open' }) */
function innerProblemOf({ path, line, inner }, { verb, name, above }) {
  const own = inner.name === undefined ? 'a function without a name' : `“${inner.name}”`;
  const way = inner.name === undefined ? 'Say' : `Make “${inner.name}” a row between them, or say`;
  return `${path}:${line} ${verb} ${name} in ${own}, which “${above}” makes and does not run or hand to anything there. ${way} in “inferred” who runs it.`;
}
/** What a use does, for a sentence. */
const VERBS = { called: 'calls', drawn: 'draws', 'handed on': 'hands on' };
/** Names a stretch of code in a sentence; nothing for a row without lines. Called by {@link unshownOf}. @example placeNameOf({ path: 'a.ts', line: 3, endLine: 9 }) // => ' (a.ts:3–9)' */
const placeNameOf = part => part ? ` (${part.path}:${part.line}–${part.endLine})` : '';
/** Says that a line runs through a function inside the row above, and what that one is handed to. An element counts for the component whose code holds it, so only one that nobody shows to be drawn says so. Called by {@link drawUse}. @example innerWordsOf({ how: 'called', inner: { handedTo: { to: 'call', name: 'map' } } }) // => ' through a function it hands to map' */
function innerWordsOf({ how, inner }) {
  if (!inner) return '';
  const { handedTo } = inner;
  if (!handedTo) return ' in a function inside it';
  if (how === 'drawn') return '';
  if (handedTo.name === undefined) return ' through a function it hands on';
  return ` through a function it hands ${handedTo.to === 'call' ? 'to' : 'on as'} ${handedTo.name}`;
}
/** Draws where the row above calls, draws or hands on a row: a link whose label is the line alone where the file is the one that row stands in. Called by {@link lineOfRow}. */
function drawUse({ use, above: [parent] }, read) {
  if (!use) return undefined;
  const label = use.path === parent.part?.path ? `line ${use.line}` : undefined;
  return element('span', { class: 'xp-use' }, ` ${use.how} ${use.how === 'handed on' ? 'at' : 'on'} `, placeLink(read, use, label), wrappable(innerWordsOf(use)));
}
/** Draws a row of code: its name, where it is declared or which module it comes from, where the row above uses it, and what its author says. Called by {@link drawComponentTree} and {@link drawCallTree}. */
function lineOfRow(entry, read, ...marks) {
  const { row, use } = entry;
  return [
    element('code', { class: 'xp-label' }, isCited(row) ? placeLink(read, row, wrappable(row.name)) : wrappable(row.name)), ...marks,
    isCited(row) ? element('span', { class: 'xp-use' }, ' ', wrappable(`${row.path}:${row.line}`)) : undefined,
    use?.module === undefined ? undefined : element('span', { class: 'xp-use' }, ` from ${use.module}`),
    drawUse(entry, read), row.text === undefined ? undefined : element('span', { class: 'xp-says' }, row.text), reasoningOf(row),
  ];
}
/** The fields of a row of code. */
const ROW_FIELDS = { id: identifier, name: textOf(TEXT_LIMITS.name), in: optional(identifier), ...PLACE_FIELDS, text: optional(textOf(TEXT_LIMITS.text)), ...INFERRED_FIELD };

/** Checks a Call Tree. Called for its records. @example checkCallTree(record, read, report) // notes "calls[1].in: no line of “save” (src/a.ts:3–9) calls “load”. …" */
const checkCallTree = ({ calls }, read, report) => { checkRows(calls, 'calls', { order: CALLS, does: 'calls' }, read, report); };
/** Draws a Call Tree: each function below the one that calls it, in the order of the calls. Called for its records. @example drawCallTree(record, read) */
function drawCallTree({ calls }, read) {
  const drawn = entry => ({ name: entry.row.name, line: lineOfRow(entry, read), rows: entry.rows.map(drawn) });
  return [treeOf([drawn(rowsOf(calls, CALLS, read)[0])])];
}

/** The prop a name means in the file that gives it: Vue takes `page-size` for `pageSize`, and in every other file a name means only itself. Called by {@link takersOf}. @example propMeantBy('page-size', 'Shelf.vue') // => 'pageSize' */
const propMeantBy = (name, path) => /\.vue$/i.test(path) ? name.replace(/-(\w)/g, (_whole, letter) => letter.toUpperCase()) : name;
/** The rows a prop goes to, each with the line that gives it. Called by {@link checkComponentTree} and {@link drawComponentTree}. @example takersOf(rows, 'query') // => [{ entry, line: 6 }] */
const takersOf = (rows, prop) => rows.flatMap(entry => {
  const { given: names = [], path } = entry.use ?? {}, given = names.find(({ name }) => propMeantBy(name, path) === propMeantBy(prop, path));
  return given ? [{ entry, line: given.line }] : [];
});
/** Checks a Component Tree, and that each prop it follows is given to one of its rows; a refusal names only props that a shown line holds. Called for its records. @example checkComponentTree(record, read, report) // notes "props[0]: no row is given “colour”; …" */
function checkComponentTree({ components, props = [] }, read, report) {
  const rows = checkRows(components, 'components', { order: ELEMENTS, does: 'draws' }, read, report);
  if (!rows) return;
  const uses = rows.flatMap(({ use }) => use ?? []), given = uses.flatMap(({ given: names }) => names), known = [...new Set(given.filter(({ isShown }) => isShown).map(({ name }) => name))];
  const spread = uses.filter(({ hasSpread }) => hasSpread).map(({ path, line }) => `${path}:${line}`);
  const instead = `${known.length ? `the rows are given ${known.join(', ')}` : `${given.length ? 'the lines that give the rows their props are hidden, because they can hold a secret' : 'no row is given a prop by its name'}, so leave “props” out`}${spread.length ? `. ${listedAs(spread)} may give more in “{...}”, which no figure can follow` : ''}.`;
  props.forEach((prop, index) => { if (!takersOf(rows, prop).length) report.add(`props[${index}]`, `no row is given “${excerptOf(prop)}” by its name; ${instead}`); });
}
/** Says who gives a prop to whom, with a link to each line; one that gives it to several is named once. Called by {@link drawComponentTree}. @example wayOf('query', takers, read) */
function wayOf(prop, takers, read) {
  const giverOf = index => takers[index]?.entry.use.by.row.name;
  const leadIn = index => giverOf(index) === giverOf(index - 1) ? ', to ' : `${index ? '; ' : ''}${giverOf(index)} gives it to `;
  return element('p', {}, element('b', {}, prop), ': ', takers.flatMap(({ entry, line }, index) => [`${leadIn(index)}${entry.row.name} on `, placeLink(read, { path: entry.use.path, line }, `line ${line}`)]), '.');
}
/** Draws a Component Tree: each component below the one that draws it, and the way of the props a reader chooses. Called for its records. @example drawComponentTree(record, read) */
function drawComponentTree({ components, props = [] }, read) {
  const rows = rowsOf(components, ELEMENTS, read), ways = props.map(prop => takersOf(rows, prop));
  const lightsOf = entry => ways.flatMap((takers, index) => takers.some(taker => taker.entry === entry || taker.entry.use.by === entry) ? [index] : []);
  const isClient = ({ row }) => isCited(row) && read.sourceOf(row.path).isClient();
  const drawn = entry => ({ name: entry.row.name, lit: lightsOf(entry), rows: entry.rows.map(drawn), line: lineOfRow(entry, read, isClient(entry) ? [' ', element('i', {}, 'use client')] : undefined) });
  return [
    props.length ? element('p', { class: 'xp-tabs' }, element('span', {}, 'Follow a prop: '), props.map((prop, index) => pressOf(index, prop))) : undefined,
    treeOf([drawn(rows[0])]),
    props.length ? element('div', { class: 'xp-below' }, ways.map((takers, index) => panelOf(index, wayOf(props[index], takers, read)))) : undefined,
  ];
}

// ---- Stack Diagram ----

/** Whether a name an author gives a part is that of the file, by letters and digits: `Next.js` and `next`. Called by {@link drawStackDiagram}. @example isNamedAlike('PostgreSQL', 'postgres') // => true */
function isNamedAlike(name, listed) {
  const [one, other] = [name, listed].map(text => text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, ''));
  return one.includes(other) || other.includes(one);
}
/** Checks a Stack Diagram: every part stands in a place, every place holds one, and every line joins two parts and cites its line or says its reason. Called for its records. @example checkStackDiagram(record, read, report) */
function checkStackDiagram({ places, parts, links = [] }, read, report) {
  const placeIds = checkDistinctIds(places, 'places', report), partIds = checkDistinctIds(parts, 'parts', report);
  parts.forEach((part, index) => {
    checkCitation(part, `parts[${index}]`, read, report);
    if (!placeIds.has(part.in)) report.add(`parts[${index}].in`, `“${part.in}” is no id of places.`);
  });
  places.forEach(({ id }, index) => { if (!parts.some(part => part.in === id)) report.add(`places[${index}]`, 'holds no part; leave it out.'); });
  checkLinks(links, 'links', partIds, read, report);
}
/** Checks arrows between things of a figure: both ends exist and differ, and each cites its line or says its reason. Called by {@link checkStackDiagram} and {@link checkLevel}. @example checkLinks([{ from: 'a', to: 'a' }], 'links', new Set(['a']), read, report) // notes "links[0].to: is where it begins; …" */
function checkLinks(links, field, ids, read, report) {
  links.forEach((link, index) => {
    const place = `${field}[${index}]`;
    for (const end of ['from', 'to']) if (!ids.has(link[end])) report.add(`${place}.${end}`, `“${link[end]}” is no id here; there are ${[...ids].join(', ')}.`);
    if (link.from === link.to) report.add(`${place}.to`, 'is where it begins; an arrow joins two things.');
    checkPlace(link, place, read, report);
  });
}
/** Draws arrows as lines of words. Called by {@link drawStackDiagram} and {@link drawLevel}. @param lightsOf - The choices that light an arrow. @example drawLinks(links, id => id, () => [], read) */
const drawLinks = (links, nameOf, lightsOf, read) => links.length ? element('ul', { class: 'xp-links' }, links.map(link => element('li', litBy(lightsOf(link)),
  element('b', {}, nameOf(link.from)), ' → ', element('b', {}, nameOf(link.to)), link.label === undefined ? undefined : `: ${link.label}`,
  isCited(link) ? element('span', { class: 'xp-use' }, ' ', placeLink(read, link)) : undefined, reasoningOf(link)))) : undefined;
/** Draws a Stack Diagram: a box for each place something runs in, its parts in it with the version their lines name, and the arrows between them. Called for its records. @example drawStackDiagram(record, read) */
function drawStackDiagram({ places, parts, links = [] }, read) {
  const indexOf = id => parts.findIndex(part => part.id === id), nameOf = id => parts[indexOf(id)].name;
  const neighboursOf = id => links.filter(({ from, to }) => from === id || to === id).flatMap(({ from, to }) => [indexOf(from), indexOf(to)]);
  const drawnPart = part => {
    const index = indexOf(part.id), { name = '', version, isForDevelopment } = read.sourceOf(part.path).listedAt(part) ?? {};
    // A version belongs to what the file names, so another name of it is shown as well.
    const shown = version === undefined || isNamedAlike(part.name, name) ? version : `${name} ${version}`;
    return element('div', litBy([...new Set([index, ...neighboursOf(part.id)])], 'xp-part'),
      pressOf(index, element('b', {}, part.name), shown === undefined ? undefined : element('span', { class: 'xp-use' }, ` ${shown}`)),
      part.role === undefined ? undefined : element('span', { class: 'xp-says' }, part.role),
      isForDevelopment ? element('i', {}, 'listed for development') : undefined);
  };
  return [
    element('div', { class: 'xp-places' }, places.map(({ id, label }) => element('div', { class: 'xp-place' }, element('p', {}, label), element('div', { class: 'xp-parts' }, parts.filter(part => part.in === id).map(drawnPart))))),
    drawLinks(links, nameOf, ({ from, to }) => [indexOf(from), indexOf(to)], read),
    element('div', { class: 'xp-below' }, parts.map((part, index) => panelOf(index, element('p', {}, element('b', {}, part.name), ' stands on ', placeLink(read, part)), codeAround(read, part)))),
    noteOf('Versions are read from the lines. In which box a part stands is reasoning.'),
  ];
}

// ---- Dependency Structure Matrix ----

/** Files whose imports the matrix counts. */
const IMPORTING_FILE = /\.(?:[cm]?[jt]s|[jt]sx|vue|svelte|astro)$/i;
/** Tests, mocks and fixtures, which import what they like; `__generated__` holds code of the project. */
const TEST_FILE = /(?:^|\/)(?:__(?:tests?|mocks?|fixtures?|snapshots?)__|fixtures?|tests?|e2e|bench(?:es)?)\/|\.(?:test|spec|test-d|bench|stories)\.[cm]?[jt]sx?$/;
/** The module of a matrix a file belongs to: that with the longest path to it. Called by {@link importsBetween}, and for the files a matrix reads. @returns Its place in the record, or -1. @example moduleAt([{ paths: ['src/'] }, { paths: ['src/ui/'] }], 'src/ui/a.ts') // => 1 */
function moduleAt(modules, file) {
  const reach = modules.map(({ paths }) => Math.max(-1, ...paths.filter(path => path === file || (isFolder(path) && file.startsWith(path))).map(path => path.length)));
  const longest = Math.max(...reach);
  return longest < 0 ? -1 : reach.indexOf(longest);
}
/** The files of a matrix whose imports count. Called by {@link importsBetween} and as the files this kind reads. @example countedFiles([{ paths: ['src/'] }], ['src/a.ts', 'src/a.test.ts']) // => ['src/a.ts'] */
const countedFiles = (modules, paths) => paths.filter(path => IMPORTING_FILE.test(path) && !TEST_FILE.test(path) && moduleAt(modules, path) !== -1).toSorted();
/**
 * Counts the imports between the modules of a matrix, in every file of them.
 * Called by the check and by the drawing of a Dependency Structure Matrix.
 * @returns `cells`, the imports by the module they stand in and the one they lead to; `files`, how many were read; `unread`, those that cannot be; `outside`, the number of imports of the project that lead to no module here; `lost`, the places of those nobody could follow.
 * @example importsBetween([{ paths: ['ui/'] }, { paths: ['lib/'] }], read).cells[0][1] // => [{ path: 'ui/a.ts', line: 1, to: 'lib/b.ts' }]
 */
function importsBetween(modules, read) {
  const indexed = indexedOf(read), all = countedFiles(modules, read.paths), unread = all.filter(path => read.sourceOf(path).isUnread()), files = all.filter(path => !unread.includes(path));
  const cells = modules.map(() => modules.map(() => [])), lost = [];
  let outside = 0;
  const count = (path, { line, target }) => {
    if (target.kind === 'lost') lost.push({ path, line });
    if (target.kind !== 'file') return;
    const to = moduleAt(modules, target.path);
    if (to === -1) outside += 1;
    else cells[moduleAt(modules, path)][to].push({ path, line, to: target.path });
  };
  for (const path of files) for (const place of read.sourceOf(path).importsTo(indexed)) count(path, place);
  return { cells, files, unread, outside, lost };
}
/**
 * Orders the modules so that as few imports as possible lead from a later one to an earlier one; where two orders do as well, the record's own stays. What still leads back belongs to a circle, which no order removes.
 * Called by {@link orderOf}. It tries each set of modules once, so ten of them need a thousand steps and not three million orders.
 * @param counts - The imports from each module to each.
 * @returns The places of the modules in their new order.
 * @example fewestBackOrder([[0, 0], [3, 0]]) // => [1, 0]
 */
function fewestBackOrder(counts) {
  const every = counts.map((_row, index) => index), best = [{ back: 0, order: [] }];
  for (let set = 1; set < 2 ** counts.length; set += 1) {
    const members = every.filter(index => set & 2 ** index);
    // Whichever stands last pays for what it imports from all the others of the set.
    best[set] = members.map(last => {
      const before = best[set - 2 ** last];
      return { back: before.back + members.reduce((sum, index) => sum + (index === last ? 0 : counts[last][index]), 0), order: [...before.order, last] };
    }).reduce((one, other) => other.back < one.back || (other.back === one.back && isEarlier(other.order, one.order)) ? other : one);
  }
  return best.at(-1).order;
}
/** Whether an order is nearer to that of the record than another. Called by {@link fewestBackOrder}. @example isEarlier([0, 2, 1], [1, 0, 2]) // => true */
const isEarlier = (one, other) => { const at = one.findIndex((index, place) => index !== other[place]); return at !== -1 && one[at] < other[at]; };
/** Orders the modules of a large circle: the one that imports most from those left, beyond what they import from it, comes next. Quick, and mostly near the best order, which nobody proves. Called by {@link orderOf}. @example fewBackOrder([[0, 1], [5, 0]]) // => [1, 0] */
function fewBackOrder(counts) {
  const left = new Set(counts.keys()), order = [];
  const leadOf = index => [...left].reduce((sum, other) => sum + counts[index][other] - counts[other][index], 0);
  while (left.size) {
    const next = [...left].reduce((best, index) => leadOf(index) > leadOf(best) ? index : best);
    order.push(next);
    left.delete(next);
  }
  return order;
}
/** Tells for each module which ones its imports lead to, also through others. Called by {@link circlesOf}. @example reachOf([[0, 1, 0], [0, 0, 1], [0, 0, 0]])[0] // => [false, true, true] */
function reachOf(counts) {
  const reach = counts.map(row => row.map(count => count > 0));
  for (const by of counts.keys()) for (const from of reach) if (from[by]) reach[by].forEach((isReached, to) => { from[to] ||= isReached; });
  return reach;
}
/** Groups the modules by the circles they form, whoever imports before what is imported, so that nothing leads back from one group to an earlier one; a module in no circle is a group of its own. Called by {@link orderOf}. @example circlesOf([[0, 1, 0], [1, 0, 1], [0, 0, 0]]) // => [[0, 1], [2]] */
function circlesOf(counts) {
  const reach = reachOf(counts), left = new Set(counts.keys()), groups = [];
  while (left.size) {
    const isFree = index => [...left].every(other => !reach[other][index] || reach[index][other]), first = [...left].find(isFree);
    const group = [...left].filter(index => index === first || (reach[first][index] && reach[index][first]));
    groups.push(group);
    group.forEach(index => left.delete(index));
  }
  return groups;
}
/** Orders the modules of a matrix ({@link fewestBackOrder}). Where they are too many to try every order, each circle among them is ordered by itself, so what leads back still belongs to one. Called by {@link drawMatrix}. @returns The `order`, and `isBest`, whether no other one has fewer imports that lead back. @example orderOf([[0, 0], [3, 0]]) // => { order: [1, 0], isBest: true } */
function orderOf(counts) {
  const isTried = ({ length }) => length <= LIMITS.tried;
  if (isTried(counts)) return { order: fewestBackOrder(counts), isBest: true };
  const groups = circlesOf(counts), within = group => group.map(row => group.map(column => counts[row][column]));
  return { order: groups.flatMap(group => (isTried(group) ? fewestBackOrder : fewBackOrder)(within(group)).map(at => group[at])), isBest: groups.every(isTried) };
}
/** Checks a Dependency Structure Matrix: each path holds code whose imports can be counted and belongs to one module, no name stands twice, and there is something to count. Called for its records. @example checkMatrix({ modules }, read, report) */
function checkMatrix({ modules }, read, report) {
  const before = report.problems.length, seen = new Set(), labels = new Set();
  modules.forEach(({ label, paths }, index) => {
    if (labels.has(label)) report.add(`modules[${index}].label`, `“${excerptOf(label)}” stands twice; a reader could not tell the two apart.`);
    labels.add(label);
    paths.forEach((path, at) => {
      const place = `modules[${index}].paths[${at}]`;
      if (seen.has(path)) report.add(place, `“${excerptOf(path)}” stands twice.`);
      else if (!countedFiles([{ paths: [path] }], read.paths).length) report.add(place, `“${excerptOf(path)}” holds no JavaScript or TypeScript code of the source index but tests; this figure counts the imports of such code. A folder ends with “/”.`);
      seen.add(path);
    });
  });
  if (report.problems.length > before) return;
  const { cells, unread, lost } = importsBetween(modules, read), isEmpty = !cells.some((row, from) => row.some((held, to) => from !== to && held.length));
  if (!isEmpty) return;
  const missing = missingWords(unread, lost);
  report.add('modules', missing ? `hold no import of each other that Codebook could follow, and ${missing}. So nothing is known of how they depend on each other; take another figure.` : 'import nothing from each other; say that in a sentence.');
}
/** Says what a matrix cannot count, with the first places. Called by {@link checkMatrix} and {@link drawMatrix}. @returns The words, or an empty text when nothing is missing. @example missingWords([], [{ path: 'a.ts', line: 3 }]) // => '1 import could not be followed to a file (a.ts:3)' */
function missingWords(unread, lost) {
  const some = places => `(${places.slice(0, LIMITS.missing).join(', ')}${places.length > LIMITS.missing ? ', …' : ''})`;
  return listedAs([
    lost.length ? `${countOf(lost.length, 'import')} could not be followed to a file ${some(lost.map(({ path, line }) => `${path}:${line}`))}` : '',
    unread.length ? `${countOf(unread.length, 'file')} could not be read ${some(unread)}` : '',
  ].filter(Boolean));
}
/** Says what the matrix shows about its order. Called by {@link drawMatrix}. @param back - The cells below the diagonal, each with `from`, `to` and its imports. @param isWhole - Whether every import was followed; otherwise the sentence says only what was found. @example verdictOf([], true) // => 'Nothing leads back: …' */
function verdictOf(back, isWhole) {
  if (!back.length) return isWhole ? 'Nothing leads back: every import goes from a part to one further down, so these parts form no circle.' : 'None of the imports Codebook could follow leads back; those it could not may.';
  const count = back.reduce((sum, { held }) => sum + held.length, 0), ending = count === 1 ? 's' : '';
  return `${countOf(count, 'import')} lead${ending} back and close${ending} a circle: ${listedAs(back.map(({ from, to, held }) => `${from} → ${to} (${held.length})`))}.`;
}
/** Draws the imports of one cell. Called by {@link drawMatrix}. @param most - How many of them are listed; the rest is counted. @example drawCell({ from: 'ui', to: 'lib', held }, 0, 6, read) */
function drawCell({ from, to, held }, index, most, read) {
  // The folder as well: a project can have a page.tsx or an index.ts in each of them.
  const nameOf = path => path.split('/').slice(-2).join('/');
  return panelOf(index, element('p', {}, element('b', {}, `${from} → ${to}`), `: ${countOf(held.length, 'import')}`),
    element('ul', { class: 'xp-links' }, held.slice(0, most).map(({ path, line, to: target }) => element('li', {}, placeLink(read, { path, line }, `${nameOf(path)}:${line}`), ` imports ${nameOf(target)}`)),
      held.length > most ? element('li', {}, `and ${held.length - most} more`) : undefined));
}
/** Draws a Dependency Structure Matrix: how many imports lead from the part of a row to that of a column, in the order in which the fewest lead back, and the lines of the cell a reader chooses. Called for its records. @example drawMatrix(record, read) */
function drawMatrix({ modules }, read) {
  const { cells, files, unread, outside, lost } = importsBetween(modules, read), missing = missingWords(unread, lost);
  const { order, isBest } = orderOf(cells.map(row => row.map(held => held.length))), labels = order.map(index => modules[index].label);
  const held = order.flatMap((row, at) => order.map((column, to) => ({ at, to: labels[to], column: to, from: labels[at], held: cells[row][column], isBack: to < at })));
  const back = held.filter(({ isBack, held: { length } }) => isBack && length);
  // What leads back comes first, so it is what a reader sees without pressing anything.
  const choices = [...back, ...held.filter(({ isBack, at, column, held: { length } }) => !isBack && at !== column && length).sort((one, other) => other.held.length - one.held.length)];
  const lightsOf = isIn => choices.flatMap((cell, index) => isIn(cell) ? [index] : []);
  const cellOf = cell => {
    const index = choices.indexOf(cell), { length } = cell.held;
    if (cell.at === cell.column) return element('td', { class: 'xp-own' }, length || '');
    if (index === -1) return element('td', {});
    return element('td', litBy([index], cell.isBack ? 'xp-against' : ''), pressOf(index, length, element('span', { class: 'sr-only' }, ` from ${cell.from} to ${cell.to}${cell.isBack ? ', which leads back' : ''}`)));
  };
  return [
    element('p', { class: 'xp-verdict' }, verdictOf(back, !missing)),
    element('div', { class: 'xp-scroll' }, element('table', { class: 'xp-matrix' },
      element('thead', {}, element('tr', {}, element('th', { scope: 'col' }, 'from ↓ to →'), labels.map((label, index) => element('th', { scope: 'col', ...litBy(lightsOf(({ column }) => column === index)) }, index + 1, element('span', { class: 'sr-only' }, ` ${label}`))))),
      element('tbody', {}, labels.map((label, row) => element('tr', {}, element('th', { scope: 'row', ...litBy(lightsOf(({ at }) => at === row)) }, `${row + 1} `, wrappable(label)), held.filter(({ at }) => at === row).map(cellOf)))))),
    noteOf(`Counted: import and export … from statements, require() and import() in ${countOf(files.length, 'file')}, those of types included and tests left out. The diagonal counts those inside a part.`,
      outside ? ` ${countOf(outside, 'import')} of the project lead${outside === 1 ? 's' : ''} to files of no part here.` : '', missing ? ` ${missing}.` : '',
      isBest ? '' : ' These parts are too many to try every order: in another one, fewer imports may lead back.'),
    element('div', { class: 'xp-below' }, choices.map((cell, index) => drawCell(cell, index, choices.length > LIMITS.many ? LIMITS.few : LIMITS.listed, read))),
  ];
}

// ---- UI → Code Map ----

/** Checks a UI → Code Map: every area stands in one before it, and cites the lines that draw it. Called for its records. @example checkCodeMap(record, read, report) // notes "areas[1].in: “side” is no id of an area before it." */
function checkCodeMap({ areas }, read, report) {
  checkDistinctIds(areas, 'areas', report);
  areas.forEach((area, index) => {
    checkArea(area, `areas[${index}]`, read, report);
    if (area.in !== undefined && !areas.slice(0, index).some(({ id }) => id === area.in)) report.add(`areas[${index}].in`, `“${area.in}” is no id of an area before it.`);
  });
}
/** Checks the lines of one area: in a script an element of the page stands there, or its author says how they draw it. Called by {@link checkCodeMap}. @example checkArea({ label: 'Title', path: 'db.ts', line: 3, has: 'query' }, 'areas[0]', read, report) // notes "areas[0].line: no element of the page stands on db.ts:3. …" */
function checkArea(area, place, read, report) {
  const source = checkCitation(area, place, read, report), { path, line, endLine = line, label, inferred } = area;
  if (!source) return;
  if (area.endLine !== undefined) checkRange(area, place, { lineCount: source.raw.length, most: CODE_LIMITS.lit }, report);
  if (inferred === undefined && source.drawsIn(line, endLine) === false) report.add(`${place}.line`, `no element of the page stands on ${path}:${line}. Cite the line that draws “${label}”, or say in “inferred” how this one does.`);
}
/** Groups the areas of one box into rows: an area marked `beside` joins the row of the one before it. Called by {@link drawCodeMap}. @example sketchRowsOf([{ id: 'a' }, { id: 'b', beside: true }, { id: 'c' }]).length // => 2 */
function sketchRowsOf(areas) {
  const rows = [];
  for (const area of areas) {
    if (area.beside && rows.length) rows.at(-1).push(area);
    else rows.push([area]);
  }
  return rows;
}
/** Draws a UI → Code Map: named areas as they stand on the screen, and for the chosen one the component and the lines that draw it. Called for its records. @example drawCodeMap(record, read) */
function drawCodeMap({ areas }, read) {
  const rowsIn = id => sketchRowsOf(areas.filter(area => area.in === id)).map(row => element('div', { class: 'xp-areas' }, row.map(drawnArea)));
  const drawnArea = area => element('div', litBy([areas.indexOf(area)], 'xp-area'), pressOf(areas.indexOf(area), area.label), rowsIn(area.id));
  const drawnPanel = (area, index) => {
    const component = read.sourceOf(area.path).componentAt(area.line);
    return panelOf(index, element('p', {}, element('b', {}, area.label), component === undefined ? ': ' : [' is drawn by ', element('code', {}, component), ': '], placeLink(read, area)),
      codeAround(read, area), area.text === undefined ? undefined : element('p', {}, area.text), reasoningOf(area));
  };
  return [
    element('div', { class: 'xp-sketch' }, rowsIn(undefined)),
    noteOf('A sketch made from the source, not a picture of the running app.'),
    element('div', { class: 'xp-below' }, areas.map(drawnPanel)),
  ];
}

// ---- Semantic Zoom ----

/** Checks one level of a Semantic Zoom. Called by {@link checkZoom}. @param isLast - Whether nothing lies further in. @example checkLevel({ label: 'Parts', boxes }, 'levels[1]', false, read, report) // notes "levels[1].boxes: needs one box with “opens”: …" */
function checkLevel({ boxes = [], arrows = [], code }, place, isLast, read, report) {
  checkContent(Boolean(boxes.length), Boolean(code), place, isLast, report);
  const ids = checkDistinctIds(boxes, `${place}.boxes`, report);
  boxes.forEach((box, index) => { checkPlace(box, `${place}.boxes[${index}]`, read, report); });
  if (boxes.length) checkWayIn(boxes.filter(({ opens }) => opens).length, `${place}.boxes`, isLast, report);
  if (boxes.length) checkLinks(arrows, `${place}.arrows`, ids, read, report);
  else if (arrows.length) report.add(`${place}.arrows`, 'join boxes, and this level has none; leave them out.');
}
/** Checks that a level shows boxes, and the last one either boxes or code. Called by {@link checkLevel}. @example checkContent(false, true, 'levels[0]', false, report) // notes "levels[0]: needs “boxes”; …" */
function checkContent(hasBoxes, hasCode, place, isLast, report) {
  if (isLast && hasBoxes === hasCode) report.add(place, 'needs either “boxes” or “code”.');
  if (!isLast && (hasCode || !hasBoxes)) report.add(place, 'needs “boxes”; “code” stands in the last level alone.');
}
/** Checks that one box of a level leads further in, and none of the last level. Called by {@link checkLevel}. @example checkWayIn(0, 'levels[0].boxes', false, report) // notes "levels[0].boxes: need one box with “opens”: …" */
function checkWayIn(count, place, isLast, report) {
  if (isLast && count) report.add(place, 'have no level further in; leave “opens” out.');
  if (!isLast && count !== 1) report.add(place, 'need one box with “opens”: the one the next level shows from inside.');
}
/** Checks a Semantic Zoom: each level leads into the next by one box, and code at the end is that of the box it stands in. Called for its records. @example checkZoom(record, read, report) */
function checkZoom({ levels }, read, report) {
  levels.forEach((level, index) => { checkLevel(level, `levels[${index}]`, index === levels.length - 1, read, report); });
  const { code } = levels.at(-1), opened = levels.at(-2).boxes?.find(({ opens }) => opens), source = code && read.sourceOf(code.path);
  if (!code) return;
  if (!source) report.add(`levels[${levels.length - 1}].code.path`, `“${excerptOf(code.path)}” is no file of the source index (includedSources).`);
  else checkRange(code, `levels[${levels.length - 1}].code`, { lineCount: source.raw.length, most: CODE_LIMITS.shown }, report);
  if (opened && isCited(opened) && opened.path !== code.path) report.add(`levels[${levels.length - 1}].code.path`, `is not the file of “${opened.label}”, the box this level shows from inside: ${opened.path}.`);
}
/** Draws one box of a level; the one that opens is pressed to go further in. Called by {@link drawLevel}. @example drawBox(box, 0, read) */
const drawBox = (box, index, read) => element('div', { class: box.opens ? 'xp-box xp-opens' : 'xp-box' },
  box.opens ? pressOf(index + 1, element('b', {}, box.label), element('span', { class: 'xp-use' }, ' look inside')) : element('b', {}, box.label),
  box.text === undefined ? undefined : element('span', { class: 'xp-says' }, box.text), isCited(box) ? element('span', { class: 'xp-at' }, placeLink(read, box)) : undefined, reasoningOf(box));
/** Draws the arrow between two boxes that stand side by side, its words as the link to its line, or the room between them. Called by {@link drawLevel}. @example drawJoint({ from: 'a', to: 'b', label: 'SQL' }, 'a', read) */
const drawJoint = (arrow, left, read) => element('div', { class: arrow ? `xp-joint${arrow.from === left ? '' : ' xp-backwards'}` : 'xp-gap' }, arrow && isTold(arrow) ? placeLink(read, arrow, arrow.label) : arrow?.label);
/** Whether an arrow between two neighbours says everything about itself: its words lead to its line. Any other one stands in words below too. Called by {@link drawJoint} and {@link drawLevel}. @example isTold({ label: 'SQL', path: 'a.ts', line: 3, has: 'query' }) // => true */
const isTold = arrow => isCited(arrow) && arrow.label !== undefined && arrow.inferred === undefined;
/** Draws one level: its boxes in a row with the arrows between neighbours, or in a grid when they are many, and in words each arrow that needs more than its label. Called by {@link drawZoom}. @example drawLevel(levels[0], 0, undefined, read) */
function drawLevel({ label, boxes = [], arrows = [], code }, index, opened, read) {
  const nameOf = id => boxes.find(box => box.id === id).label, isChain = boxes.length <= LIMITS.chained;
  const between = (one, other) => arrows.find(({ from, to }) => (from === one && to === other) || (from === other && to === one));
  const joints = isChain ? boxes.slice(1).map((box, at) => between(boxes[at].id, box.id)) : [];
  const drawnBoxes = boxes.flatMap((box, at) => [at && isChain ? drawJoint(joints[at - 1], boxes[at - 1].id, read) : undefined, drawBox(box, index, read)]);
  return panelOf(index, element('p', {}, element('b', {}, label), opened === undefined ? undefined : `: inside ${opened.label}`),
    boxes.length ? element('div', { class: isChain ? 'xp-chain' : 'xp-grid' }, drawnBoxes) : undefined, drawLinks(arrows.filter(arrow => !(joints.includes(arrow) && isTold(arrow))), nameOf, () => [], read),
    code && [element('p', { class: 'xp-at' }, placeLink(read, code)), codeAround(read, code)]);
}
/** Draws a Semantic Zoom: one thing at several distances, one of them seen at a time. Called for its records. @example drawZoom(record, read) */
const drawZoom = ({ levels }, read) => [
  element('p', { class: 'xp-tabs' }, levels.map(({ label }, index) => pressOf(index, `${index + 1} ${label}`))),
  element('div', { class: 'xp-below' }, levels.map((level, index) => drawLevel(level, index, levels[index - 1]?.boxes.find(({ opens }) => opens), read))),
];

// ---- The page script: it operates what is printed and builds nothing but buttons ----

/** Makes each row of a tree fold what stands below it. Called by {@link operateStructure}. @returns Whether every button has its rows. @example operateFolds(figure) // => true */
function operateFolds(figure) {
  const folds = [...figure.querySelectorAll('button[data-fold]')].map(button => ({ button, rows: button.closest('li').lastElementChild }));
  if (!folds.every(({ rows }) => rows.tagName === 'UL')) return false;
  for (const { button, rows } of folds) button.addEventListener('click', () => {
    rows.hidden = !rows.hidden;
    button.setAttribute('aria-expanded', String(!rows.hidden));
  });
  return true;
}
/** Shows the panel of what a reader presses and lights what belongs to it. A button inside a panel that goes away hands the keyboard to the one that stays. Called by {@link operateStructure}. @returns Whether each button has its panel. @example operateChoices(figure) // => true */
function operateChoices(figure) {
  const texts = [...figure.querySelectorAll('[data-press]')], panels = [...figure.querySelectorAll('[data-panel]')], lit = [...figure.querySelectorAll('[data-lit]')];
  if (!texts.length) return !panels.length;
  if (!isCounted(panels, 'panel') || !texts.every(text => Number(text.dataset.go) in panels)) return false;
  const buttons = texts.map(toButton);
  const show = chosen => {
    panels.forEach((panel, index) => { panel.hidden = index !== chosen; });
    for (const button of buttons) button.setAttribute('aria-pressed', String(Number(button.dataset.go) === chosen));
    for (const part of lit) part.classList.toggle('xp-lit', part.dataset.lit.split(' ').includes(String(chosen)));
  };
  const choose = pressed => {
    const chosen = Number(pressed.dataset.go);
    show(chosen);
    if (pressed.closest('[data-panel]')) buttons.find(button => Number(button.dataset.go) === chosen && !button.closest('[data-panel]')).focus();
    figure.querySelector('[data-said]').textContent = panels[chosen].firstElementChild.textContent;
  };
  for (const button of buttons) button.addEventListener('click', () => choose(button));
  show(0);
  return true;
}
/** Makes one figure of this family operable when what is printed has the form it needs. Called by {@link startStructures}. @example operateStructure(figure) // => true */
function operateStructure(figure) {
  return holdsParts(figure, ['[data-said]']) && operateFolds(figure) && operateChoices(figure);
}
/**
 * Makes the figures of this family operable; one that fails to start stays readable and stops no other.
 * Runs once at the end of a page that has one, as the last line of this family’s script.
 * @example startStructures(document)
 */
function startStructures(root) {
  const kinds = ['annotated-file-tree', 'component-tree', 'call-tree', 'stack-diagram', 'dependency-structure-matrix', 'ui-to-code-map', 'semantic-zoom'];
  for (const figure of root.querySelectorAll('figure[data-explainer]')) {
    if (!kinds.includes(figure.dataset.explainer)) continue;
    try { if (!operateStructure(figure)) continue; } catch { continue; }
    figure.dataset.live = '';
    for (const control of figure.querySelectorAll('[data-control]')) control.hidden = false;
  }
}
/** Every function of the page script, each written so that it needs only the others of this list and the page. */
const PAGE_FUNCTIONS = [isCounted, holdsParts, toButton, operateFolds, operateChoices, operateStructure, startStructures];
/** The style of this family, beside that every figure shares (`explainer-lines.mjs`). */
const STRUCTURE_STYLES = `
.xp-use,.wiki-article .codebook-explainer .xp-hint,.codebook-explainer .xp-part i{font-size:.75rem;color:var(--muted)}.xp-says,.xp-box>.xp-at{display:block}.xp-label{overflow-wrap:anywhere}.wiki-article .codebook-explainer .xp-hint{margin-top:.5rem}
.wiki-article .codebook-explainer :is(.xp-tree,.xp-links){list-style:none;margin:0;padding:0}.wiki-article .codebook-explainer .xp-tree .xp-tree{margin-left:.65rem;padding-left:.75rem;border-left:1px solid var(--border)}
.xp-tree li{margin:0}[data-live] .xp-branch:not(:has(.xp-fold)){padding-left:2rem}[data-live] .xp-below .xp-panel[hidden]{display:none!important}.xp-branch{display:flex;gap:.35rem;align-items:baseline;padding:.2rem .3rem}.xp-branch>div{min-width:0}.xp-fold button{width:1.35rem;height:1.35rem;padding:0;border:0;border-radius:4px;background:none;line-height:1}.xp-fold button:hover{background:var(--panel-2)}.xp-fold button::before{content:"▾"}.xp-fold [aria-expanded=false]::before{content:"▸"}
.wiki-article .codebook-explainer .xp-tabs{display:flex;flex-wrap:wrap;gap:.3rem .5rem;align-items:center}.codebook-explainer .xp-tabs .xp-press{width:auto;padding:.1rem .55rem;border:1px solid var(--border);border-radius:4px}.codebook-explainer :is(.xp-tabs,.xp-part,.xp-matrix,.xp-area,.xp-box) button[aria-pressed=true]{color:var(--link);border-color:var(--link);font-weight:600}
.xp-places{display:grid;grid-template-columns:repeat(auto-fit,minmax(10rem,1fr));gap:.7rem}.xp-place{border:1px dashed var(--muted);border-radius:6px;padding:.3rem .6rem .6rem}.xp-place>p{font-size:.8rem;color:var(--muted)}.xp-parts{display:grid;gap:.4rem}.codebook-explainer :is(.xp-part,.xp-box){border:1px solid var(--border);border-radius:4px;padding:.3rem .5rem;min-width:0;overflow-wrap:anywhere}.codebook-explainer :is(.xp-part,.xp-box) .xp-press{display:block}
.wiki-article .codebook-explainer .xp-links{margin-top:.5rem}.xp-links li{padding:.1rem .3rem}
.wiki-article .codebook-explainer .xp-matrix{width:auto}.wiki-article .codebook-explainer .xp-matrix :is(th,td){padding:.15rem .3rem;text-align:center;min-width:2.1rem}.wiki-article .codebook-explainer .xp-matrix th[scope=row]{text-align:left;min-width:6rem;font-weight:400}.codebook-explainer .xp-matrix .xp-press{display:block;text-align:center}.codebook-explainer .xp-matrix .xp-own{background:var(--panel-2);color:var(--muted)}.codebook-explainer .xp-matrix .xp-against{box-shadow:inset 0 0 0 2px var(--link);font-weight:600}
.xp-sketch{border:1px solid var(--border);border-radius:6px;padding:.4rem}.xp-areas{display:flex;flex-wrap:wrap;gap:.4rem}.xp-areas+.xp-areas{margin-top:.4rem}.codebook-explainer .xp-area{flex:1 1 5rem;min-width:0;border:1px dashed var(--border);border-radius:4px;padding:.25rem .45rem;overflow-wrap:anywhere}.xp-area>.xp-areas{margin-top:.3rem}
.xp-chain{display:flex;align-items:stretch}.xp-chain .xp-box{flex:1 1 9rem}.xp-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(10rem,1fr));gap:.6rem}.codebook-explainer .xp-opens{border:2px solid var(--link)}
.xp-gap{flex:0 0 1rem}.xp-joint{flex:0 1 6rem;min-width:3.5rem;display:flex;flex-direction:column;justify-content:center;padding:0 .2rem;font-size:.75rem;color:var(--muted);text-align:center;overflow-wrap:anywhere}.xp-joint::after{content:"→";font-size:1.1rem;line-height:1}.xp-backwards::after{content:"←"}
@container (max-width:36rem){.xp-chain{flex-direction:column}.xp-gap{flex-basis:.6rem}.xp-chain .xp-box{flex-basis:auto}.xp-joint{flex:none;padding:.2rem 0}.xp-joint::after{content:"↓"}.xp-backwards::after{content:"↑"}}
@media print{.codebook-explainer .xp-below .xp-panel[hidden]{display:block!important}.xp-below .xp-panel+.xp-panel{margin-top:.8rem}}
`.trim();

// ---- The family ----

/** Ends the drawing of a kind with the sentence for a page without its script and the place where the script speaks. Used in {@link STRUCTURE_KINDS}. @example withEnd(drawCallTree)(record, read) */
const withEnd = draw => (record, read) => [...draw(record, read), ...drawnEnd()];
/** The fields of an arrow. */
const LINK_FIELDS = { from: identifier, to: identifier, label: optional(textOf(LABEL)), ...PLACE_FIELDS, ...INFERRED_FIELD };
/** The kinds of this family by their name on the Explainer Pattern page. */
const STRUCTURE_KINDS = new Map([
  ['annotated-file-tree', {
    fields: { files: listOf(1, ANY_NUMBER, { path: textOf(TEXT_LIMITS.path), role: textOf(TEXT_LIMITS.text), line: optional(lineNumber), has: optional(textOf(TEXT_LIMITS.piece)), source: newerField(4, objectOf(CITED_FIELDS)), ...INFERRED_FIELD }) },
    check: checkFileTree, draw: withEnd(drawFileTree),
  }],
  ['component-tree', {
    fields: { components: listOf(2, ANY_NUMBER, ROW_FIELDS), props: optional(listForm(1, ANY_NUMBER, textOf(TEXT_LIMITS.name))) },
    check: checkComponentTree, draw: withEnd(drawComponentTree), filesOf: filesOfRows('components', ELEMENTS),
  }],
  ['call-tree', {
    fields: { calls: listOf(2, ANY_NUMBER, ROW_FIELDS) },
    check: checkCallTree, draw: withEnd(drawCallTree), filesOf: filesOfRows('calls', CALLS),
  }],
  ['stack-diagram', {
    fields: {
      places: listOf(1, ANY_NUMBER, { id: identifier, label: textOf(LABEL) }),
      parts: listOf(1, ANY_NUMBER, { id: identifier, name: textOf(TEXT_LIMITS.name), in: identifier, role: optional(textOf(TEXT_LIMITS.text)), ...CITED_FIELDS }),
      links: optional(listOf(1, ANY_NUMBER, LINK_FIELDS)),
    },
    check: checkStackDiagram, draw: withEnd(drawStackDiagram),
  }],
  ['dependency-structure-matrix', {
    fields: { modules: listOf(2, LIMITS.modules, { label: textOf(TEXT_LIMITS.name), paths: listForm(1, ANY_NUMBER, textOf(TEXT_LIMITS.path)) }) },
    check: checkMatrix, draw: withEnd(drawMatrix), filesOf: ({ modules }, paths) => [...countedFiles(modules, paths), ...manifestsOf(paths)],
  }],
  ['ui-to-code-map', {
    fields: { areas: listOf(1, ANY_NUMBER, { id: identifier, label: textOf(LABEL), in: optional(identifier), beside: optional(marked), ...CITED_FIELDS, endLine: optional(lineNumber), text: optional(textOf(TEXT_LIMITS.text)), ...INFERRED_FIELD }) },
    check: checkCodeMap, draw: withEnd(drawCodeMap),
  }],
  ['semantic-zoom', {
    fields: {
      levels: listOf(2, ANY_NUMBER, {
        label: textOf(LABEL),
        boxes: optional(listOf(1, ANY_NUMBER, { id: identifier, label: textOf(LABEL), text: optional(textOf(TEXT_LIMITS.text)), ...PLACE_FIELDS, opens: optional(marked), ...INFERRED_FIELD })),
        arrows: optional(listOf(1, ANY_NUMBER, LINK_FIELDS)),
        code: optional(objectOf({ path: textOf(TEXT_LIMITS.path), line: lineNumber, endLine: lineNumber })),
      }),
    },
    check: checkZoom, draw: withEnd(drawZoom),
  }],
]);
/** The family as `explainer-families.mjs` lists it. */
export const STRUCTURE = {
  module: 'explainer-structure.mjs', reference: 'explainer-structure.md', since: 3,
  kinds: STRUCTURE_KINDS, styles: STRUCTURE_STYLES, script: () => pageScriptOf([], PAGE_FUNCTIONS, 'startStructures(document);'),
};
