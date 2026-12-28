/**
 * The family of Explainer Patterns that compares and measures: Before / After Toggle, Literate Diff, Comparison Matrix and Treemap.
 *
 * What a chat gets wrong here, Codebook does itself: it reads the earlier text of a file from Git, finds what changed, looks for what a cell calls missing, and counts lines and files. The record only chooses and says it in words.
 * Its style and its script are printed into a page that holds one of its figures, beside those of `explainer-lines.mjs`.
 * Listed in `explainer-families.mjs`.
 */
import { ANY_NUMBER, checkCitation, checkDistinctIds, checkRange, CITED_FIELDS, CODE_LIMITS, cutNote, drawnEnd, elementWith, excerptOf, holdsParts, identifier, INFERRED_FIELD, isCounted, lineNumber, listForm, listOf, markOf, MASK, objectOf, optional, pageScriptOf, PIECE_MIN, PLACE_FIELDS, placeLink, reasoningOf, shownLinesOf, TEXT_LIMITS, textOf, toButton, wrappable } from './explainer-kit.mjs';

/** Draws an element of this family: the shared ones, a changed line, and the map of sizes. */
const element = elementWith(['del', 'details', 'ins', 'rect', 'summary', 'svg', 'text', 'ul'], ['aria-label', 'data-all', 'data-back', 'data-flip', 'data-fold', 'data-holder', 'data-pick', 'data-value', 'data-want', 'data-was', 'dx', 'height', 'role', 'width', 'x', 'y']);

// ---- Checks of single fields ----

/** Checks a field that takes one of a few words. Used for the fields of a kind. @example oneOf(['lines', 'files'])('bytes', 'measure', report) // notes "measure: must be “lines” or “files”." */
const oneOf = words => (value, place, report) => { if (!words.includes(value)) report.add(place, `must be ${words.map(word => typeof word === 'string' ? `“${word}”` : word).join(', ').replace(/, ([^,]*)$/, ' or $1')}.`); };
/** Checks the hash of a commit. A branch or a tag is refused, because it can name another commit when the Wiki is updated. Used for the fields of a kind. @example commitHash('v1.2', 'commit', report) // notes "commit: must be the hash of a commit, …" */
const commitHash = (value, place, report) => { if (typeof value !== 'string' || !/^[0-9a-f]{7,64}$/.test(value)) report.add(place, 'must be the hash of a commit, 7 or more of its digits; “git rev-list -n 1 NAME” gives that of a tag or a branch.'); };
/** Says that a path is no indexed file. Called by the checks of the kinds that read a whole piece of a file. @example unindexed('a.ts') // => '“a.ts” is no file of the source index (includedSources).' */
const unindexed = path => `“${excerptOf(path)}” is no file of the source index (includedSources).`;

// ---- What changed between two versions of a file ----

/** The most lines that may have changed between two versions, so that a comparison stays quick and a figure stays small. */
const MOST_CHANGES = 2_000;
/** The digits of a commit's hash a figure shows. */
const SHOWN_HASH = 10;

/** Whether the furthest way onto a diagonal takes a line of the later version; otherwise it leaves out one of the earlier. Called by {@link furthestOn} and {@link keptLinesOf}. @example takesLaterLine(0, 0, () => 0) // => true */
const takesLaterLine = (diagonal, changes, reachOf) => diagonal === -changes || (diagonal !== changes && reachOf(diagonal - 1) < reachOf(diagonal + 1));
/** How far the earlier version is read on a diagonal after one change more, all equal lines behind it included. Called by {@link waysBetween}. @example furthestOn(0, 0, () => 0, ['a'], ['a']) // => 1 */
function furthestOn(diagonal, changes, reachOf, one, other) {
  let at = takesLaterLine(diagonal, changes, reachOf) ? reachOf(diagonal + 1) : reachOf(diagonal - 1) + 1;
  while (at < one.length && at - diagonal < other.length && one[at] === other[at - diagonal]) at += 1;
  return at;
}
/**
 * Finds the fewest changes that lead from one list of lines to another (Myers, “An O(ND) Difference Algorithm”, 1986), with what was reached before each change.
 * Called by {@link keptLinesOf}.
 * @returns For each number of changes, the reach on every diagonal before it; undefined for more than {@link MOST_CHANGES}.
 * @example waysBetween(['a'], ['a']).length // => 1
 */
function waysBetween(one, other) {
  const most = Math.min(one.length + other.length, MOST_CHANGES), middle = most + 1, reach = new Int32Array(2 * most + 3), ways = [];
  const reachOf = diagonal => reach[middle + diagonal];
  for (let changes = 0; changes <= most; changes += 1) {
    ways.push(reach.slice(middle - changes - 1, middle + changes + 2));
    for (let diagonal = -changes; diagonal <= changes; diagonal += 2) {
      const at = furthestOn(diagonal, changes, reachOf, one, other);
      reach[middle + diagonal] = at;
      if (at >= one.length && at - diagonal >= other.length) return ways;
    }
  }
  return undefined;
}
/** The lines that stand in both versions: the place in the earlier one with that in the later. Called by {@link rowsBetween}. @returns Undefined for two versions with too many changes. @example keptLinesOf(['a', 'b'], ['b']) // => Map { 1 => 0 } */
function keptLinesOf(one, other) {
  // A new file and a deleted one keep nothing, however long they are.
  if (!one.length || !other.length) return new Map();
  const ways = waysBetween(one, other), kept = new Map();
  if (!ways) return undefined;
  let at = one.length, to = other.length;
  for (let changes = ways.length - 1; changes >= 0; changes -= 1) {
    const reachOf = diagonal => ways[changes][diagonal + changes + 1], diagonal = at - to;
    const isLater = takesLaterLine(diagonal, changes, reachOf), start = isLater ? reachOf(diagonal + 1) : reachOf(diagonal - 1) + 1;
    while (at > start) { at -= 1; to -= 1; kept.set(at, to); }
    if (isLater) to -= 1;
    else at -= 1;
  }
  return kept;
}
/** The most lines a group of changes is moved to stand where Git shows it, in each direction. */
const MOST_MOVED = 100;
/** The most empty lines looked over beside a group; more say no more. */
const MOST_BLANKS = 20;
/** The nearest line with text from a place on, in one direction. Called by {@link cutCostOf}. @returns `blanks`, the empty lines before it, and its `indent`, -1 where the file ends. @example textFrom(['', '  a'], 0, 1) // => { blanks: 1, indent: 2 } */
function textFrom(texts, from, step) {
  let at = from;
  while (texts[at] !== undefined && !texts[at].trim() && Math.abs(at - from) < MOST_BLANKS) at += step;
  return { blanks: Math.abs(at - from), indent: texts[at] === undefined ? -1 : texts[at].length - texts[at].trimStart().length };
}
/** How badly a group of changes begins or ends at a place: a line with little indentation behind an empty one is best. These are the weights that decide in Git's own “indent heuristic” (xdiff). Called by {@link asGitPlaces}. @example cutCostOf(['}', '', 'a()'], 2) // => -30 */
function cutCostOf(texts, at) {
  const above = textFrom(texts, at - 1, -1), below = textFrom(texts, at, 1);
  return below.indent * 60 - 30 * (above.blanks + below.blanks) + 6 * below.blanks;
}
/** How many lines a group of changes can be moved in a direction and still be the same change: each line it takes in equals the one it gives back. Called by {@link asGitPlaces}. @example roomOf({ from: 1, to: 3 }, -1, [' ', '+', '+'], ['}', 'b', '}']) // => 1 */
function roomOf({ from, to }, step, signs, texts) {
  const [taken, given] = step < 0 ? [from - 1, to - 1] : [to, from];
  let moves = 0;
  while (moves < MOST_MOVED && signs[taken + step * moves] === ' ' && texts[taken + step * moves] === texts[given + step * moves]) moves += 1;
  return moves;
}
/**
 * Moves each group of lines that were only added or only removed to where Git shows it. Where a function is added above another, the comment sign that both begin with can belong to either; Git, by whose difference a chat reads the change, takes the whole new function.
 * Called by {@link rowsBetween}.
 * @param signs - The signs of the rows; those of a moved group are changed.
 * @param texts - Their texts, which stay in this order.
 * @example asGitPlaces([' ', '+', '+', '+'], ['/**', ' * B', 'b()', '/**']) // => ['+', '+', '+', ' ']
 */
function asGitPlaces(signs, texts) {
  for (let from = 0, to = 0; from < signs.length; from = Math.max(to, from + 1)) {
    const sign = signs[from];
    to = from + 1;
    while (signs[to] === sign) to += 1;
    // Lines that replaced others stand beside those.
    if (sign === ' ' || [signs[from - 1], signs[to]].some(beside => beside !== undefined && beside !== ' ')) continue;
    const up = roomOf({ from, to }, -1, signs, texts), down = roomOf({ from, to }, 1, signs, texts);
    const costs = Array.from({ length: up + down + 1 }, (_nothing, index) => cutCostOf(texts, from - up + index) + cutCostOf(texts, to - up + index));
    const moved = costs.lastIndexOf(Math.min(...costs)) - up;
    signs.fill(' ', from, to).fill(sign, from + moved, to + moved);
    to += moved;
  }
  return signs;
}
/** A line as two versions are compared: without the mark a file can begin with and without white space at its end, which no figure can show. Called by {@link rowsBetween}. @example comparedText('a()  ') // => 'a()' */
const comparedText = line => line.replace(/^\uFEFF/, '').trimEnd();
/**
 * Lists the lines of two versions in one order: a line of both once, and where lines were replaced first the earlier ones, then the later ones.
 * Called by {@link comparisonOf}.
 * @param was - The lines of the earlier version.
 * @param is - Those of the later.
 * @returns Rows with their `sign` (`-` only in the earlier version, `+` only in the later, a blank in both) and their numbers there, `old` and `now`; undefined for two versions with too many changes.
 * @example rowsBetween(['a', 'b'], ['a', 'c']) // => [{ sign: ' ', old: 1, now: 1 }, { sign: '-', old: 2 }, { sign: '+', now: 2 }]
 */
function rowsBetween(was, is) {
  const one = was.map(comparedText), other = is.map(comparedText), kept = keptLinesOf(one, other), signs = [], texts = [];
  if (!kept) return undefined;
  const add = (sign, text) => { signs.push(sign); texts.push(text); };
  let next = 0;
  const addUpTo = end => { for (; next < end; next += 1) add('+', other[next]); };
  one.forEach((text, index) => {
    const at = kept.get(index);
    if (at === undefined) return add('-', text);
    addUpTo(at);
    add(' ', text);
    next = at + 1;
  });
  addUpTo(other.length);
  let old = 0, now = 0;
  return asGitPlaces(signs, texts).map(sign => {
    if (sign !== '+') old += 1;
    if (sign !== '-') now += 1;
    return { sign, old: sign === '+' ? undefined : old, now: sign === '-' ? undefined : now };
  });
}
/** Whether a row stands in one version only. Called wherever rows are read. @example isChanged({ sign: ' ' }) // => false */
const isChanged = row => row !== undefined && row.sign !== ' ';
/** Whether a source hides a part of a line. Called by {@link shownSidesOf}. @example isMasked('key = [masked]') // => true */
const isMasked = text => text.includes(MASK);
/**
 * Works out what a figure may show of two versions beside each other: every figure, citation and refusal of a comparison reads the lines from here.
 * The gate of the page has hidden each value at every other place already (`readBehindGate` of `explainer-patterns.mjs`). Beside another version also a common word says too much: `const t = 'test'` tells what stands behind today's `const token = [masked]`. So a line of one version is hidden when it repeats any word that another one hides, and a line that stands in both when one of them hides it.
 * Called by {@link comparisonOf}.
 * @param versions - Every version of a file the page's figures compare, those of today too.
 * @returns The sources `was` and `now`, each with its lines as they are (`raw`) and as they may be shown (`shown`).
 * @example shownSidesOf([{ sign: '-', old: 1 }], was, now, [was]).was.shown // => ['[masked]'] for a line whose value today's version hides
 */
function shownSidesOf(rows, was, now, versions) {
  const before = [...was.shown], after = [...now.shown];
  const isRepeated = (line, own) => [now, ...versions].some(version => version !== own && version.isRepeatedByLine(line));
  for (const { sign, old, now: at } of rows) {
    if (sign === '-') { if (isRepeated(was.raw[old - 1], was)) before[old - 1] = MASK; }
    else if (sign === '+') { if (isRepeated(now.raw[at - 1], now)) after[at - 1] = MASK; }
    else before[old - 1] = after[at - 1] = isMasked(before[old - 1]) ? before[old - 1] : after[at - 1];
  }
  return { was: { raw: was.raw, shown: before }, now: { raw: now.raw, shown: after } };
}
/** A file that is not there: the earlier side of a new file, and today's side of a deleted one. */
const NO_FILE = { raw: [], shown: [], isRepeatedByLine: () => false };
/** The least share of the lines of the shorter version that the other one holds, for both to be one file under two names. Git asks for half; a file that was renamed long ago has changed since. */
const RENAMED_SHARE = 0.2;
/** Whether enough lines with a word in them stand in both versions. Called by {@link comparisonOf}. @example isOneFile([{ sign: ' ', old: 1, now: 1 }], ['a()'], ['a()']) // => true */
function isOneFile(rows, was, now) {
  const hasWord = line => /[\p{L}\p{N}]/u.test(line), kept = rows.filter(({ sign, now: at }) => sign === ' ' && hasWord(now[at - 1])).length;
  return kept > 0 && kept >= RENAMED_SHARE * Math.min(was.filter(hasWord).length, now.filter(hasWord).length);
}
/**
 * Says why a path is not the earlier name of a file: a file that was renamed stood under the old name only, and stands under the new one only.
 * Called by {@link comparisonOf} for a record with `oldPath`.
 * @returns The sentence, or undefined. @example renameProblemOf({ commit, path: 'login.ts', oldPath: 'logout.ts' }, earlier, read) // => '“logout.ts” still stands in the project, …'
 */
function renameProblemOf({ commit, path, oldPath }, earlier, read) {
  const at = earlier.commit.slice(0, SHOWN_HASH);
  if (!read.earlierOf(commit, path).isMissing) return `“${path}” stood in ${at} under this path, so it had no other one. Leave oldPath out.`;
  return earlier.isGone ? undefined : `“${oldPath}” still stands in the project, so ${path} is another file and not its new name. Leave oldPath out; a literate-diff tells code that moved as "removed" from the one file and "added" in the other.`;
}
/** Both sides of a file under one path: it may be new since the commit, or gone today. Called by {@link sidesOf}. @returns `was` and `now`, with `newProblem` for a new file, or `problem`. @example sidesOfOnePath('a.ts', earlier, now).was.raw // => ['a()'] */
function sidesOfOnePath(path, earlier, now) {
  if (earlier.problem !== undefined && !(earlier.isMissing && now)) return earlier;
  if (!now && !earlier.isGone) return { problem: `“${path}” still stands in the project but is no file of the source index (includedSources), so nobody can say what was removed from it. Index it, or leave this out.` };
  return { earlier, was: earlier.source ?? NO_FILE, now: now ?? NO_FILE, newProblem: earlier.problem };
}
/** Both sides of a file that had another path. Called by {@link sidesOf}. @returns `was` and `now`, or `problem`. @example sidesOfRenamed({ commit, path: 'b.ts', oldPath: 'a.ts' }, earlier, read).was.raw // => ['a()'] */
function sidesOfRenamed(asked, earlier, read) {
  const problem = earlier.problem ?? renameProblemOf(asked, earlier, read);
  return problem === undefined ? { earlier, was: earlier.source, now: read.sourceOf(asked.path) } : { problem, isAboutCommit: earlier.isAboutCommit, isAboutOldPath: true };
}
/** Reads both sides of a comparison. Called by {@link comparisonOf}. @returns `was` and `now` with what was read of the commit as `earlier`, or `problem` with what it is about. @example sidesOf({ commit, path: 'a.ts', oldPath: 'a.ts' }, read).was.raw // => ['a()'] */
function sidesOf(asked, read) {
  const { commit, path, oldPath } = asked, earlier = read.earlierOf(commit, oldPath);
  return oldPath === path ? sidesOfOnePath(path, earlier, read.sourceOf(path)) : sidesOfRenamed(asked, earlier, read);
}
/** What stands behind the hash and the day of a commit that is no ancestor of the checked-out version, or not known to be one. Called by {@link comparisonOf}. @example placeInHistoryOf({ isAside: true }) // => ', on another branch' */
const placeInHistoryOf = ({ isAside, isUnplaced }) => `${isAside ? ', on another branch' : ''}${isUnplaced ? ', not known to come before the indexed version' : ''}`;
/** Compares both sides of a file. Called by {@link comparedVersions}, which describes the result. @example comparisonOf({ commit: '3f2a91c', path: 'a.ts', oldPath: 'a.ts' }, read).at // => '3f2a91c04e' */
function comparisonOf(asked, read) {
  const { path, oldPath } = asked, sides = sidesOf(asked, read), { problem, earlier, was, now, newProblem } = sides;
  if (problem !== undefined) return sides;
  const rows = rowsBetween(was.raw, now.raw), at = earlier.commit.slice(0, SHOWN_HASH);
  if (!rows) return { problem: `${path} changed in more than ${MOST_CHANGES} lines since ${at}. Take a later commit, or say the change in a sentence.` };
  if (oldPath !== path && !isOneFile(rows, was.raw, now.raw)) return { isAboutOldPath: true, problem: `too few lines of “${oldPath}” at ${at} stand in ${path}, so nothing shows that it is the same file. Leave oldPath out; a literate-diff tells it as "removed" and "added".` };
  return { rows, ...shownSidesOf(rows, was, now, read.versions.map(([, source]) => source)), newProblem, name: `${oldPath} at ${at}`, oldPath, at, isDeleted: now === NO_FILE, from: `${at}${earlier.date === undefined ? '' : `, ${earlier.date}`}${placeInHistoryOf(earlier)}` };
}
/** The comparisons made so far, by the reader of a page and what was asked: the check, the drawing and all parts of one file read the same rows. */
const comparisons = new WeakMap();
/**
 * Reads a file at an earlier commit and compares it with the indexed version.
 * Called by the check and the drawing of both kinds that compare versions.
 * @param asked - `commit`, the `path`, and `oldPath` where the file had another path then.
 * @param read - `versions` lists every version of a file the page compares, `sourceOf(path)` answers the indexed file, `earlierOf(commit, path)` the earlier one: its `source`, the whole hash as `commit`, its `date`, `isAside` for one of another branch and `isUnplaced` for one whose place nobody knows; or a `problem`, which says with `isAboutCommit` that no path could change it and with `isMissing` that the file did not stand there. `isGone` says that no file stands at the path today.
 * @returns `rows` with both sources (`now`, `was`) as they may be shown, `name`, how a refusal calls the earlier version, and `from`, how a figure does; `newProblem` for a file that did not stand there, and `isDeleted` for one that is gone; or `problem` with `isAboutCommit` or `isAboutOldPath`.
 * @example comparedVersions({ commit: '3f2a91c', path: 'a.ts' }, read).name // => 'a.ts at 3f2a91c04e'
 */
function comparedVersions({ commit, path, oldPath = path }, read) {
  const known = comparisons.get(read) ?? new Map(), key = JSON.stringify([commit, oldPath, path]);
  comparisons.set(read, known);
  if (!known.has(key)) known.set(key, comparisonOf({ commit, path, oldPath }, read));
  return known.get(key);
}
/** Notes why two versions cannot be compared, at the field that has to change. Called by the checks of both kinds. @example addProblemOf({ problem, isAboutCommit: true }, { path: 'code.path', oldPath: 'oldPath' }, report) */
const addProblemOf = ({ problem, isAboutCommit, isAboutOldPath }, places, report) => {
  const place = isAboutOldPath ? places.oldPath : places.path;
  report.add(isAboutCommit ? 'commit' : place, problem);
};
/** Groups the places of rows that follow each other. Called by {@link changedPlacesOf} and {@link drawLeftOut}. @example groupsOf([1, 2, 5]) // => [[1, 2], [5]] */
function groupsOf(places) {
  const groups = [];
  for (const place of places) {
    if (groups.at(-1)?.at(-1) === place - 1) groups.at(-1).push(place);
    else groups.push([place]);
  }
  return groups;
}
/** How a range of lines is written. Called for every place a figure or a refusal names. @example rangeText(3, 5) // => '3–5' */
const rangeText = (first, last) => first === last ? String(first) : `${first}–${last}`;
/** The same with its word. Called by the sentences of a refusal and by {@link missingTextOf}. @example linesText(3, 5) // => 'lines 3–5' */
const linesText = (first, last) => `line${first === last ? '' : 's'} ${rangeText(first, last)}`;
/** A number with the word it counts. @example counted(2, 'line') // => '2 lines' */
const counted = (count, word) => `${count.toLocaleString('en-US')} ${word}${count === 1 ? '' : 's'}`;
/** Says what changed at a group of places: the lines that came, by their numbers now, and how many went. Called by {@link changedPlacesOf} and {@link drawLeftOut}. @returns `text`, and `line` and `endLine` for lines that can be opened. @example placeTextOf([{ sign: '-', old: 4 }], rows, [0]) // => { text: '1 line removed before line 1' } */
function placeTextOf(rows, group) {
  const came = group.map(place => rows[place]).filter(({ sign }) => sign === '+'), gone = group.length - came.length;
  if (came.length) return { line: came[0].now, endLine: came.at(-1).now, text: gone ? `, ${counted(gone, 'line')} replaced` : '' };
  const next = rows.slice(group.at(-1)).find(({ now }) => now !== undefined), where = next ? ` before line ${next.now}` : ' at the end';
  // A file that is gone has no line to name a place by.
  return { text: `${counted(gone, 'line')} removed${rows.some(({ now }) => now !== undefined) ? where : ''}` };
}
/** What a chat most often gets wrong: it names the commit that made the change, which holds the new lines already. Said where a line did not change. */
const BEFORE_THE_CHANGE = '“commit” has to be the one before the change: “git rev-parse HASH~1” gives the one before HASH, which made it.';
/** How many changed places a refusal names, and a Literate Diff lists as not explained. */
const NAMED_PLACES = 6;
/** Lists where a file changed, for a refusal that has to name the right lines. Called by the checks of both kinds that compare versions. @example changedPlacesOf(rows) // => 'Changed there: 14–18, 40, 2 lines removed before line 52.' */
function changedPlacesOf(rows) {
  const groups = groupsOf(rows.flatMap((row, place) => isChanged(row) ? [place] : []));
  if (!groups.length) return 'The file is the same in both versions.';
  const named = groups.slice(0, NAMED_PLACES).map(group => { const { line, endLine, text } = placeTextOf(rows, group); return line === undefined ? text : rangeText(line, endLine); });
  return `Changed there: ${named.join(', ')}${groups.length > NAMED_PLACES ? ` and ${groups.length - NAMED_PLACES} places more` : ''}.`;
}
/** The text of a row as it may be shown ({@link shownSidesOf}). Called by {@link drawRows} and wherever such a text is read. @example shownTextOf({ sign: '+', now: 1 }, { now: { shown: ['a'] } }) // => 'a' */
const shownTextOf = ({ old, now }, versions) => now === undefined ? versions.was.shown[old - 1] : versions.now.shown[now - 1];
/** The line that a changed line replaced, or was replaced by: the one at the same place of the group beside it. Called by {@link changeStartOf}. @returns Its row, or undefined. @example partnerOf(rows, { sign: '-', old: 5 }).sign // => '+' */
function partnerOf(rows, row) {
  const at = rows.indexOf(row), first = endOf(rows, at, -1, row.sign), last = endOf(rows, at, 1, row.sign);
  if (row.sign === '-') return rows[last + 1]?.sign === '+' ? rows[last + 1 + at - first] : undefined;
  return rows[first - 1]?.sign === '-' ? rows[endOf(rows, first - 1, -1, '-') + at - first] : undefined;
}
/** How many characters of a changed line stand before what changed in it. Called by {@link drawRows} for a line that is too long to be shown whole. @returns Undefined for a line that has no other one to compare it with. @example changeStartOf({ sign: '-', old: 5 }, versions) // => 324 */
function changeStartOf(row, versions) {
  const partner = isChanged(row) ? partnerOf(versions.rows, row) : undefined;
  if (partner?.sign === row.sign || !isChanged(partner)) return undefined;
  const text = shownTextOf(row, versions), other = shownTextOf(partner, versions);
  let at = 0;
  while (at < text.length && text[at] === other[at]) at += 1;
  return at;
}
/** The element of a row by its sign: a browser and a screen reader know what was deleted and what was inserted. */
const ROW_TAGS = { ' ': 'span', '-': 'del', '+': 'ins' };
/** Draws rows of two versions as lines of code, with the indentation they share taken off. A very long line is cut around what changed in it, or around the piece a part cites. Called by both kinds that compare versions. @param attributesOf - The number and further attributes of a row. @param hasOf - The cited piece of a row, if any. @returns One element for each row. @example drawRows([{ sign: '+', now: 4 }], versions, ({ now }) => ({ 'data-line': now })) */
const drawRows = (rows, versions, attributesOf, hasOf = () => undefined) => {
  const texts = rows.map(row => shownTextOf(row, versions));
  const kept = rows.flatMap((row, index) => texts[index].length > CODE_LIMITS.line ? [{ line: index + 1, at: changeStartOf(row, versions), has: hasOf(row) }] : []);
  const lines = shownLinesOf(texts, 1, rows.length, kept);
  return rows.map((row, index) => element(ROW_TAGS[row.sign], { class: 'xp-line', ...attributesOf(row, index) }, lines[index].text, cutNote(lines[index]), '\n'));
};

// ---- Before / After Toggle ----

/** The rows of a piece of the indexed file, with the earlier lines it replaced; a piece that begins or ends with the file has what was removed there as well. Called by {@link checkBeforeAfterToggle} and {@link drawBeforeAfterToggle}. @example pieceOf([{ sign: '-', old: 1 }, { sign: '+', now: 1 }], { line: 1, endLine: 1 }).length // => 2 */
function pieceOf(rows, { line, endLine }) {
  const first = rows.findIndex(({ now }) => now === line), last = rows.findIndex(({ now }) => now === endLine);
  let from = first, to = last;
  // What a changed first line replaced stands above it.
  if (rows[first].sign === '+' || line === 1) while (isChanged(rows[from - 1])) from -= 1;
  if (rows.at(-1).sign === '-' && rows.findLastIndex(({ now }) => now !== undefined) === last) to = rows.length - 1;
  return rows.slice(from, to + 1).filter(({ now }) => now === undefined || now >= line);
}
/** Whether a reader could see no difference between the two states of a piece, as when a hidden value is all that changed. Called by {@link pieceProblemOf}. @example looksTheSame([{ sign: '-', old: 1 }, { sign: '+', now: 1 }], versions) // => true for “key = [masked]” in both */
const looksTheSame = (piece, versions) => {
  const [was, is] = ['-', '+'].map(sign => piece.filter(row => row.sign === sign).map(row => comparedText(shownTextOf(row, versions))).join('\n'));
  return was === is;
};
/** Says why a piece has no two states, or that one is too long. Called by {@link checkBeforeAfterToggle}. @returns The sentence, or undefined. @example pieceProblemOf([{ sign: '+', now: 1 }], versions, code) // => 'did not stand in 3f2a91c04e at all, …' */
function pieceProblemOf(piece, versions, { path, line, endLine }) {
  const { rows, at } = versions, earlier = piece.filter(({ old }) => old !== undefined);
  if (!piece.some(isChanged)) return `${linesText(line, endLine)} of ${path} ${line === endLine ? 'is' : 'are'} the same in ${at}, so there is nothing to switch. ${changedPlacesOf(rows)} ${BEFORE_THE_CHANGE}`;
  if (!earlier.length) return `${linesText(line, endLine)} of ${path} did not stand in ${at}, so there is no before. Take in the lines around them that did, or show the new code with numbered-callouts.`;
  if (earlier.length > CODE_LIMITS.shown) return `these lines were ${earlier.length} lines in ${at}; at most ${CODE_LIMITS.shown} fit. Choose a smaller piece.`;
  return looksTheSame(piece, versions) ? `${linesText(line, endLine)} of ${path} would look the same in ${at}: what changed there can be a secret, so Codebook hides it. Say the change in a sentence.` : undefined;
}
/** Checks what the fields of a Before / After Toggle say together. Called once every field has its form. @example checkBeforeAfterToggle(record, read, report) */
function checkBeforeAfterToggle({ commit, code, oldPath }, read, report) {
  const source = read.sourceOf(code.path);
  if (!source) return report.add('code.path', unindexed(code.path));
  checkRange(code, 'code', { lineCount: source.raw.length, most: CODE_LIMITS.shown }, report);
  const versions = comparedVersions({ commit, path: code.path, oldPath }, read), places = { path: 'code.path', oldPath: 'oldPath' };
  if (versions.problem !== undefined) return addProblemOf(versions, places, report);
  // A new file has no before.
  if (versions.newProblem !== undefined) return report.add('code.path', versions.newProblem);
  const problem = report.problems.length ? undefined : pieceProblemOf(pieceOf(versions.rows, code), versions, code);
  if (problem) report.add('code', problem);
}
/** Puts the two states of one place into it, so that nothing around it moves when the reader switches. Called by {@link drawBeforeAfterToggle}. @example swap('span', ['a'], ['b']) */
const swap = (tag, was, is) => element(tag, { class: 'xc-swap' }, element('span', { class: 'xc-was' }, was), element('span', { class: 'xc-is' }, is));
/** Draws rows that follow each other: lines of both versions as they are, changed ones as two states of one place, where a state without a line says what is missing. Called by {@link drawBeforeAfterToggle}. @example swappedRows([{ row: { sign: '+' }, line }]) */
function swappedRows(run) {
  if (!isChanged(run[0].row)) return run.map(({ line }) => line);
  const [was, is] = ['-', '+'].map(sign => run.filter(({ row }) => row.sign === sign).map(({ line }) => line));
  const gap = text => element('span', { class: 'xc-gap' }, text);
  return swap('span', was.length ? was : gap(`+ ${counted(is.length, 'line')} added here`), is.length ? is : gap(`− ${counted(was.length, 'line')} removed here`));
}
/** Splits drawn rows where unchanged ones and changed ones meet. Called by {@link drawBeforeAfterToggle}. @example runsOf(drawn).length // => 3 */
function runsOf(drawn) {
  const runs = [];
  for (const entry of drawn) {
    if (runs.length && isChanged(runs.at(-1)[0].row) === isChanged(entry.row)) runs.at(-1).push(entry);
    else runs.push([entry]);
  }
  return runs;
}
/** Draws a Before / After Toggle: the code of both versions in one place and a sentence for each. A page without the script shows both at once. Called for its records. @example drawBeforeAfterToggle(record, read) */
function drawBeforeAfterToggle({ commit, code, oldPath, before, after, inferred }, read) {
  const versions = comparedVersions({ commit, path: code.path, oldPath }, read), piece = pieceOf(versions.rows, code);
  const lines = drawRows(piece, versions, ({ sign, old, now }) => ({ 'data-line': now ?? old, 'data-was': sign === ' ' ? old : undefined })), earlier = piece.flatMap(({ old }) => old ?? []);
  const side = (name, text) => [element('b', {}, name), ' ', element('span', { class: 'xc-claim' }, text)];
  return [
    element('p', { class: 'xp-bar', 'data-control': true, hidden: true }, element('button', { type: 'button', class: 'xc-flip', 'data-flip': true }, element('span', {}, 'Before'), element('span', {}, 'After'))),
    swap('p', side('Before', before), side('After', after)), reasoningOf({ inferred }),
    element('p', { class: 'xp-at xc-swap' }, element('span', { class: 'xc-was' }, wrappable(`${oldPath ?? code.path}:${rangeText(earlier[0], earlier.at(-1))}`), ` at ${versions.from}`), element('span', { class: 'xc-is' }, placeLink(read, code), ' as indexed')),
    element('pre', { class: 'xp-code xc-diff' }, element('code', {}, runsOf(piece.map((row, index) => ({ row, line: lines[index] }))).map(swappedRows))),
  ];
}

// ---- Literate Diff ----

/** What a part of a Literate Diff can show: the sign of its rows, and in which version its lines are counted. */
const CHANGES = { added: { sign: '+', number: 'now' }, removed: { sign: '-', number: 'old' }, same: { sign: ' ', number: 'now' } };
/** The rows around a part that stand beside it, those behind them that are folded, and the fewest worth folding, on each side. */
const AROUND = { shown: 2, folded: 10, fewest: 3 };

/** The first and the last row a part names: up to its `endLine`, or without one all lines of its kind that follow each other there. Called by {@link checkPart} and {@link shownPartsOf}. @returns Undefined when the line is no line of this kind. @example spanOf({ change: 'added', line: 2 }, rows) // => { from: 4, to: 6 } */
function spanOf({ change, line, endLine }, rows) {
  const { sign, number } = CHANGES[change], from = rows.findIndex(row => row.sign === sign && row[number] === line);
  if (from === -1) return undefined;
  if (endLine !== undefined) return { from, to: rows.findIndex(row => row[number] === endLine) };
  return change === 'same' ? { from, to: from } : { from: endOf(rows, from, -1, sign), to: endOf(rows, from, 1, sign) };
}
/** The last row of one sign in a direction. Called by {@link spanOf} and {@link shownPartsOf}. @example endOf([{ sign: '+' }, { sign: '+' }], 0, 1, '+') // => 1 */
function endOf(rows, from, step, sign) {
  let at = from;
  while (rows[at + step]?.sign === sign) at += step;
  return at;
}
/** Checks that a cited line is what the part calls it, and that all lines are the same where it says so of several. Called by {@link checkPart} once the citation holds. @example checkChange({ change: 'added', line: 3 }, 'parts[0]', versions, report) // notes "parts[0].change: line 3 of a.ts stands in 3f2a91c04e too, …" */
function checkChange({ change, path, line, endLine }, place, { rows, at }, report) {
  const span = spanOf({ change, line, endLine }, rows), changed = span && change === 'same' ? rows.slice(span.from, span.to + 1) : [];
  if (changed.some(isChanged)) return report.add(`${place}.endLine`, `lines ${rangeText(line, endLine)} of ${path} are not all the same in ${at}. ${changedPlacesOf(changed)} End before that, or cite it as "added" or "removed".`);
  if (span) return;
  if (change === 'same') return report.add(`${place}.change`, `line ${line} of ${path} is new since ${at}: write "change": "added".`);
  const where = change === 'added' ? `line ${line} of ${path} stands in ${at} too, so it was not added` : `line ${line} of the earlier version still stands in ${path}, so it was not removed`;
  report.add(`${place}.change`, `${where}. ${changedPlacesOf(rows)} For a line that stays write "change": "same" and its number in the indexed file. ${BEFORE_THE_CHANGE}`);
}
/** Checks one part of a Literate Diff: its file in both versions, and its line there. A file that is gone is no file of the index, and only what was removed can be told of it. Called by {@link checkLiterateDiff}. @example checkPart(part, 'parts[0]', record.commit, read, report) */
function checkPart(part, place, commit, read, report) {
  const mayBeGone = part.change === 'removed' && part.oldPath === undefined;
  if (!mayBeGone && !read.sourceOf(part.path)) return report.add(`${place}.path`, unindexed(part.path));
  const versions = comparedVersions({ commit, path: part.path, oldPath: part.oldPath }, read);
  if (versions.problem === undefined) checkPartLine(part, place, versions, report);
  else addProblemOf(versions, { path: `${place}.path`, oldPath: `${place}.oldPath` }, report);
}
/** Checks that a part's line stands in the version it names and changed as the part says. Called by {@link checkPart}. @example checkPartLine(part, 'parts[0]', versions, report) */
function checkPartLine(part, place, versions, report) {
  // A removed line stands only in the earlier version, so it is looked for there.
  const isEarlier = part.change === 'removed', source = isEarlier ? versions.was : versions.now;
  if (isEarlier && versions.newProblem !== undefined) return report.add(`${place}.path`, versions.newProblem);
  if (!checkCitation({ ...part, path: isEarlier ? versions.name : part.path }, place, { sourceOf: () => source }, report)) return;
  const found = report.problems.length;
  if (part.endLine !== undefined) checkRange(part, place, { lineCount: source.raw.length, most: CODE_LIMITS.shown }, report);
  if (report.problems.length === found) checkChange(part, place, versions, report);
}
/** Checks that the parts of one file name one earlier path for it: a file had one name at a commit. Called by {@link checkLiterateDiff}. @example checkOldPaths([{ path: 'b.ts', oldPath: 'a.ts' }, { path: 'b.ts' }], report) // notes "parts[1].oldPath: parts[0] names “a.ts” …" */
function checkOldPaths(parts, report) {
  parts.forEach(({ path, oldPath = path }, index) => {
    const first = parts.findIndex(part => part.path === path), { oldPath: named = path } = parts[first];
    if (named !== oldPath) report.add(`parts[${index}].oldPath`, `parts[${first}] names “${excerptOf(named)}” as the path of ${excerptOf(path)} at the commit; every part of one file has to name the same.`);
  });
}
/**
 * Works out the rows each part shows. What a part's lines replaced, or were replaced by, is shown with them, unless another part shows it.
 * Called by {@link checkLiterateDiff} and {@link drawLiterateDiff}.
 * @param parts - The record's parts, each with its `versions`.
 * @returns For each part `own`, the places of its rows, `from` and `to`, where what changed at its place begins and ends.
 * @example shownPartsOf([{ change: 'added', line: 2, versions }])[0].own // => [3, 4, 5]
 */
function shownPartsOf(parts) {
  const spans = parts.map(part => ({ ...spanOf(part, part.versions.rows), rows: part.versions.rows, sign: CHANGES[part.change].sign }));
  const isShownBy = ({ rows, from, to, sign }, other, at) => rows === other.rows && at >= from && at <= to && rows[at].sign === sign;
  return spans.map(span => {
    const { rows, sign } = span, from = sign === '+' ? endOf(rows, span.from, -1, '-') : span.from, to = sign === '-' ? endOf(rows, span.to, 1, '+') : span.to;
    const places = Array.from({ length: to - from + 1 }, (_nothing, index) => from + index);
    return { from, to, own: places.filter(at => rows[at].sign === ' ' || !spans.some(other => other !== span && isShownBy(other, span, at)) || isShownBy(span, span, at)) };
  });
}
/** Checks what the fields of a Literate Diff say together. Called once every field has its form. @example checkLiterateDiff(record, read, report) */
function checkLiterateDiff({ commit, parts }, read, report) {
  parts.forEach((part, index) => {
    // A commit that cannot be read is said once.
    if (!report.problems.some(problem => problem.startsWith('commit: '))) checkPart(part, `parts[${index}]`, commit, read, report);
  });
  checkOldPaths(parts, report);
  if (report.problems.length) return;
  shownPartsOf(withVersions(parts, commit, read)).forEach(({ own }, index) => {
    if (own.length > CODE_LIMITS.shown) report.add(`parts[${index}].line`, `the lines that changed together there are ${own.length}; at most ${CODE_LIMITS.shown} fit. Choose some of them with line and endLine.`);
  });
  if (parts.every(({ change }) => change === 'same')) report.add('parts', 'none shows a line that changed; cite what was added or removed.');
}
/** Each part with the two versions of its file. Called by {@link checkLiterateDiff} and {@link drawLiterateDiff}. @example withVersions(parts, '3f2a91c', read)[0].versions.name // => 'a.ts at 3f2a91c04e' */
const withVersions = (parts, commit, read) => parts.map(part => ({ ...part, versions: comparedVersions({ commit, path: part.path, oldPath: part.oldPath }, read) }));
/** The unchanged rows on one side of a part, up to the next change, nearest first. What stands between and another part shows is passed over, unless the numbers of the lines would then leave a gap. Called by {@link drawPartCode}. @example unchangedFrom(rows, 7, 1, at => false) // => [8, 9] */
function unchangedFrom(rows, edge, step, isPassed) {
  const places = [];
  let at = edge + step;
  while (isPassed(at)) at += step;
  for (; rows[at]?.sign === ' ' && places.length < AROUND.shown + AROUND.folded; at += step) places.push(at);
  return places;
}
/** Those of the unchanged rows on one side of a part that are folded: all behind the nearest ones, unless they are too few to fold. An empty line at the edge shows nothing, so it is folded too. Called by {@link drawPartCode}. @example foldedOf([8, 9], versions) // => [] */
function foldedOf(places, versions) {
  let shown = places.length < AROUND.shown + AROUND.fewest ? places.length : AROUND.shown;
  while (shown && !shownTextOf(versions.rows[places[shown - 1]], versions).trim()) shown -= 1;
  return places.slice(shown);
}
/** Draws the code of a part: its rows, the nearest unchanged ones on each side, and more of those folded. The lines are counted in the version the part speaks of, and those of the other one have no number. Called by {@link drawLiterateDiff}. @param others - The places of the rows that other parts show of this file. @returns `code`, and `folded`, how many rows are folded. @example drawPartCode(shown, part, new Set()).folded // => 14 */
function drawPartCode({ from, to, own }, { versions, change, line, has }, others) {
  const { rows } = versions, isPassed = at => others.has(at) && isChanged(rows[at]) && rows[at][CHANGES[change].number] === undefined;
  const above = unchangedFrom(rows, from, -1, isPassed), below = unchangedFrom(rows, to, 1, isPassed);
  const folded = new Set([...foldedOf(above, versions), ...foldedOf(below, versions)]);
  // So few are only empty lines at the edges, which nobody misses.
  const isLeftOut = at => folded.size < AROUND.fewest && folded.has(at), places = [...above.reverse(), ...own, ...below].filter(at => !isLeftOut(at));
  const lines = drawRows(places.map(at => rows[at]), versions, (row, index) => ({ 'data-line': row[CHANGES[change].number], ...folded.has(places[index]) ? { 'data-fold': true, hidden: true } : {} }), row => row[CHANGES[change].number] === line ? has : undefined);
  return { code: element('pre', { class: 'xp-code xc-diff' }, element('code', {}, lines)), folded: folded.size < AROUND.fewest ? 0 : folded.size };
}
/** What stands behind the place of a part: what its lines are in the two versions, and the other path or the missing file on one side. Called by {@link drawPartPlace}. @example standingOf('same', versions) // => ', the same in both versions' */
function standingOf(change, { at, oldPath, isDeleted, newProblem }, path) {
  if (change === 'removed') return ` at ${at}, ${isDeleted ? 'gone with its file' : 'removed since'}`;
  if (newProblem !== undefined) return `, in a file that did not stand in ${at}`;
  return `${change === 'same' ? ', the same in both versions' : ''}${oldPath === path ? '' : `, in ${oldPath} then`}`;
}
/** Where a part stands: exactly the lines of its kind that it shows, those of the indexed file as links, or those of the earlier version by name. Called by {@link drawLiterateDiff}. @example drawPartPlace(part, own, read) */
function drawPartPlace({ path, change, versions }, own, read) {
  const { sign, number } = CHANGES[change], lines = own.map(at => versions.rows[at]).filter(row => row.sign === sign).map(row => row[number]);
  const ranges = groupsOf(lines).map(group => ({ line: group[0], endLine: group.at(-1) })), textOf = ({ line, endLine }) => rangeText(line, endLine);
  if (change === 'removed') return element('p', { class: 'xp-at' }, wrappable(`${versions.oldPath}:${ranges.map(textOf).join(', ')}`), standingOf(change, versions, path));
  const links = ranges.flatMap((range, index) => index ? [', ', placeLink(read, { path, ...range }, textOf(range))] : [placeLink(read, { path, ...range })]);
  return element('p', { class: 'xp-at' }, links, standingOf(change, versions, path));
}
/** Lists the changes of the named files that no part shows, empty lines aside, so that nobody takes the figure for the whole change. Called by {@link drawLiterateDiff}. @returns The paragraph, or undefined when every change is shown. @example drawLeftOut(parts, shown, read) */
function drawLeftOut(parts, shown, read) {
  const byRows = new Map();
  parts.forEach(({ path, versions, versions: { rows } }, index) => byRows.set(rows, { path, versions, own: [...byRows.get(rows)?.own ?? [], ...shown[index].own] }));
  const places = [...byRows].flatMap(([rows, { path, own, versions }]) => {
    const isShown = new Set(own), hasText = group => group.some(at => shownTextOf(rows[at], versions).trim());
    return groupsOf(rows.flatMap((row, at) => isChanged(row) && !isShown.has(at) ? [at] : [])).filter(hasText).map(group => ({ path, count: group.length, ...placeTextOf(rows, group) }));
  });
  if (!places.length) return undefined;
  // The largest places, in the order of the files: a changed import says less than a changed function.
  const largest = new Set(places.toSorted((one, other) => other.count - one.count).slice(0, NAMED_PLACES));
  const named = places.filter(place => largest.has(place)).map(place => element('li', {}, place.line === undefined ? [wrappable(place.path), `: ${place.text}`] : [placeLink(read, place), place.text]));
  return element('div', { class: 'xc-rest' }, element('p', {}, 'Also changed in these files since then, and not explained here:'), element('ul', {}, named, places.length > NAMED_PLACES ? element('li', {}, `${counted(places.length - NAMED_PLACES, 'place')} more`) : undefined));
}
/** Draws a Literate Diff: the parts of a change in the order that explains it, each with its reason and its lines, and what it leaves out. Called for its records. @example drawLiterateDiff(record, read) */
function drawLiterateDiff({ commit, parts }, read) {
  const compared = withVersions(parts, commit, read), shown = shownPartsOf(compared);
  return [
    element('p', { class: 'xp-at' }, `What changed from ${compared[0].versions.from}, to the indexed version`),
    element('ol', { class: 'xc-parts' }, compared.map((part, index) => {
      const others = new Set(compared.flatMap((other, at) => at !== index && other.versions.rows === part.versions.rows ? shown[at].own : [])), { code, folded } = drawPartCode(shown[index], part, others);
      return element('li', {},
        element('div', {}, element('p', { class: 'xc-title' }, markOf(index), ' ', element('strong', {}, part.title)), element('p', {}, part.text), reasoningOf(part)),
        element('div', {}, drawPartPlace(part, shown[index].own, read), code, folded ? element('span', { class: 'xp-press xc-unfold', 'data-press': true, 'data-go': index }, `${counted(folded, 'unchanged line')} around`) : undefined));
    })),
    drawLeftOut(compared, shown, read),
  ];
}

// ---- Comparison Matrix ----

/** Says what a cell lacks to be known: a cited line, a piece its thing does not hold, or a reason. Called by {@link checkMatrixCell}. @returns The sentence, or undefined. @example proofProblemOf({ thing: 'a', value: 'yes' }) // => 'needs its proof: a cited line …' */
function proofProblemOf(cell) {
  const given = ['path', 'line', 'has'].filter(name => cell[name] !== undefined), isCited = given.length === 3;
  if (!isCited && given.length) return `cites a line with path, line and has together; it has only ${given.join(' and ')}.`;
  if (cell.absent !== undefined) return isCited ? 'has a cited line and “absent”; keep the one that proves the value.' : undefined;
  if (cell.value === undefined) return 'needs a value, or “absent” with a piece the source does not hold.';
  return isCited || cell.inferred !== undefined ? undefined : 'needs its proof: a cited line (path, line, has), “absent” with a piece the source does not hold, or “inferred” with the reason.';
}
/** The words and the signs of a line of code; characters nobody sees belong to neither. */
const CODE_PARTS = /[\p{L}\p{M}\p{N}_$]+|[^\s\p{L}\p{M}\p{N}_$]/gu;
/** A text that ends or begins with a word. */
const ENDS_WITH_WORD = /[\p{L}\p{M}\p{N}_$]$/u, BEGINS_WITH_WORD = /^[\p{L}\p{M}\p{N}_$]/u;
/**
 * Writes lines of code as one text in which a formatter's choices make no difference: no white space but between two words, one kind of quote mark, no comma before a closing bracket, small letters. So `db.select(` is found where the source writes `db` and `.select(` on two lines.
 * Called by {@link checkAbsent} for a thing's lines and for the piece it looks for.
 * @returns The `text`, and `lineOf(place)`, the index of the line a place of it comes from.
 * @example codeTextOf(['return db', "  .select('a',", ')']).text // => "return db.select('a')"
 */
function codeTextOf(lines) {
  const begins = [];
  let text = '';
  lines.forEach((line, index) => {
    // Characters nobody sees are taken out first, or they would cut a word in two.
    for (const part of line.replace(/\p{Cf}+/gu, '').match(CODE_PARTS) ?? []) {
      if (/[)\]}]/.test(part) && text.endsWith(',')) text = text.slice(0, -1);
      if (BEGINS_WITH_WORD.test(part) && ENDS_WITH_WORD.test(text.slice(-2))) text += ' ';
      begins.push({ place: text.length, index });
      text += /["`]/.test(part) ? "'" : part.toLowerCase();
    }
  });
  return { text, lineOf: place => begins.findLast(begin => begin.place <= place)?.index ?? 0 };
}
/** Checks that the lines of a thing do not hold the piece a cell calls missing, however they are wrapped and quoted ({@link codeTextOf}). Called by {@link checkMatrixCell}. @example checkAbsent({ absent: 'timeout' }, thing, 'rows[0].cells[0]', read, report) // notes "rows[0].cells[0].absent: a.ts holds this piece on line 4. …" */
function checkAbsent({ absent }, { path, line, endLine }, place, read, report) {
  const piece = codeTextOf([absent]).text, first = endLine === undefined ? 1 : line;
  if (piece.length < PIECE_MIN) return report.add(`${place}.absent`, `is too short to be looked for; write at least ${PIECE_MIN} characters.`);
  const { text, lineOf } = codeTextOf(read.sourceOf(path).raw.slice(first - 1, endLine)), at = text.indexOf(piece);
  if (at === -1) return;
  const from = first + lineOf(at), to = first + lineOf(at + piece.length - 1);
  report.add(`${place}.absent`, `${path} holds this piece on ${linesText(from, to)}. Cite ${from === to ? 'that line' : 'one of them'}, or name a piece that is really missing.`);
}
/** Checks one cell. Called by {@link checkMatrixRow}. @example checkMatrixCell(cell, things.get(cell.thing), 'rows[0].cells[0]', read, report) */
function checkMatrixCell(cell, thing, place, read, report) {
  if (!thing) return report.add(`${place}.thing`, `“${cell.thing}” is no id of things.`);
  const problem = proofProblemOf(cell);
  if (problem) return report.add(place, problem);
  if (cell.path !== undefined) checkCitation(cell, place, read, report);
  else if (cell.absent !== undefined && read.sourceOf(thing.path)) checkAbsent(cell, thing, place, read, report);
}
/** Checks that a row has one cell for each thing. Called by {@link checkComparisonMatrix}. @example checkMatrixRow({ cells: [] }, things, 'rows[0]', read, report) // notes "rows[0].cells: has none for “a”; …" */
function checkMatrixRow({ cells }, things, place, read, report) {
  cells.forEach((cell, index) => checkMatrixCell(cell, things.get(cell.thing), `${place}.cells[${index}]`, read, report));
  for (const id of things.keys()) {
    const count = cells.filter(({ thing }) => thing === id).length;
    if (count !== 1) report.add(`${place}.cells`, count ? `has ${count} for “${id}”; write one.` : `has none for “${id}”; write its value, or “absent” with a piece its source does not hold.`);
  }
}
/** Checks what the fields of a Comparison Matrix say together. Called once every field has its form. @example checkComparisonMatrix(record, read, report) */
function checkComparisonMatrix({ things, rows }, read, report) {
  checkDistinctIds(things, 'things', report);
  things.forEach((thing, index) => {
    const place = `things[${index}]`, source = checkCitation(thing, place, read, report);
    if (source && thing.endLine !== undefined) checkRange(thing, place, { lineCount: source.raw.length, most: source.raw.length }, report);
  });
  const byId = new Map(things.map(thing => [thing.id, thing]));
  rows.forEach((row, index) => checkMatrixRow(row, byId, `rows[${index}]`, read, report));
}
/** The last part of a path. Called by {@link missingTextOf} and {@link drawProof}. @example fileNameOf('src/a.ts') // => 'a.ts' */
const fileNameOf = path => path.split('/').at(-1);
/** Says what was looked for and is not there, and in which lines. Called by {@link drawProof} and {@link drawReason}. @example missingTextOf('timeout', { path: 'src/a.ts' }) // => 'no “timeout” in a.ts' */
const missingTextOf = (absent, { path, line, endLine }) => `no “${absent}” in ${endLine === undefined ? fileNameOf(path) : linesText(line, endLine)}`;
/** What proves a cell: a link to its line, or the piece that was looked for and is not there. A value with a missing piece has it in its reason ({@link drawReason}). Called by {@link drawMatrixRow}. @example drawProof({ absent: 'timeout' }, { path: 'src/a.ts' }, read) // draws "no “timeout” in a.ts" */
function drawProof({ path, line, absent, value }, thing, read) {
  if (absent !== undefined) return value === undefined ? element('span', { class: 'xp-at' }, missingTextOf(absent, thing)) : undefined;
  // The head of the column names the thing's own file already.
  return path === undefined ? undefined : element('span', { class: 'xp-at' }, placeLink(read, { path, line }, path === thing.path ? `line ${line}` : wrappable(`${fileNameOf(path)}:${line}`)));
}
/** Why a cell has its value, where no line shows it. A missing piece proves only that it is missing, so a value that is drawn from it is reasoning. Called by {@link drawMatrixRow}. @example drawReason({ value: 'no', absent: 'lock' }, { path: 'src/a.ts' }) // draws "Reasoning no “lock” in a.ts" */
function drawReason({ value, absent, inferred }, thing) {
  const missing = value === undefined || absent === undefined ? undefined : missingTextOf(absent, thing);
  const reasons = [missing, inferred].filter(reason => reason !== undefined);
  return reasoningOf({ inferred: reasons.length ? reasons.join('; ') : undefined });
}
/** The value a cell shows. A piece that was not found says nothing about other lines, so the cell does not either. Called by {@link drawMatrixRow}. @example valueOf({ absent: 'timeout' }) // => 'Not found' */
const valueOf = ({ value }) => value ?? 'Not found';
/** Draws one row: the property, and for each thing its value with what proves it. A value that some of the things share can be pressed. Called by {@link drawComparisonMatrix}. @example drawMatrixRow(row, 0, things, read) */
function drawMatrixRow({ property, cells }, index, things, read) {
  const ordered = things.map(({ id }) => cells.find(({ thing }) => thing === id)), values = ordered.map(valueOf);
  return element('tr', { role: 'row' }, element('th', { scope: 'row', role: 'rowheader' }, property), ordered.map((cell, at) => {
    const same = values.filter(value => value === values[at]).length, isShared = same > 1 && same < values.length;
    return element('td', { role: 'cell', 'data-value': values.indexOf(values[at]) },
      element('b', { class: 'xc-of', 'aria-hidden': 'true' }, things[at].label), ' ',
      isShared ? element('span', { class: 'xp-press', 'data-want': index, 'data-go': at }, values[at]) : element('span', {}, values[at]), ' ',
      drawProof(cell, things[at], read), drawReason(cell, things[at]));
  }));
}
/** Draws a Comparison Matrix: things side by side, their properties one below the other. Called for its records. @example drawComparisonMatrix(record, read) */
function drawComparisonMatrix({ things, rows }, read) {
  return [
    element('p', { class: 'xp-bar xc-bar', 'data-control': true, hidden: true }, element('button', { type: 'button', 'data-all': true }, 'Show all'), element('span', { 'data-count': true }, `${things.length} of ${things.length}`), element('span', { class: 'xc-hint' }, 'Press a value to keep the things that share it, or two names to see only those two.')),
    element('div', { class: 'xp-scroll' }, element('table', { class: 'xc-matrix', role: 'table' },
      element('thead', { role: 'rowgroup' }, element('tr', { role: 'row' }, element('th', { scope: 'col', role: 'columnheader' }, 'Property'), things.map((thing, index) => element('th', { scope: 'col', role: 'columnheader' }, element('span', { class: 'xp-press', 'data-pick': index, 'data-go': index }, element('span', {}, wrappable(thing.label))), element('span', { class: 'xp-at' }, placeLink(read, thing)))))),
      element('tbody', { role: 'rowgroup' }, rows.map((row, index) => drawMatrixRow(row, index, things, read))))),
  ];
}

// ---- Treemap ----

/** The map's height, and the width its cells are laid out for, in CSS pixels. Across, a cell takes its share of whatever width the page gives. */
const MAP = { width: 640, height: 320, head: 21 };
/** What keeps the map readable: the most cells of an opened folder and of a folder inside it, the smallest share of either, and the most folders that can be opened. What gets no cell of its own is one cell together, and the list below the map names each of it with its size ({@link drawSmaller}). */
const MAP_LIMITS = { cells: 14, inner: 8, share: 0.01, innerArea: 0.05, folders: 24 };
/** The widths of a page, in rem, from which a label can stand in its cell ({@link fitClassOf}); 16 CSS pixels each. */
const FIT_WIDTHS = [18, 22, 26, 30, 34, 38, 42, 46, 50, 60];
/** The width of a character and what a label keeps free of its cell, in CSS pixels. */
const LABEL = { character: 6.5, margin: 12 };

/** The path of a folder as the index writes it: “src/” is “src”, “.” is the project, and “.github” keeps its dot. Called for a Treemap's folders. @example folderOf('./src/') // => 'src' */
const folderOf = path => path.replace(/^\.(?:\/+|$)/, '').replace(/\/+$/, '');
/** Whether a path is a folder's own or lies in it; the project holds every path. Called for a Treemap's folders. @example liesIn('src/a.ts', 'src') // => true */
const liesIn = (path, folder) => folder === '' || path === folder || path.startsWith(`${folder}/`);
/** The indexed files a Treemap measures. Called by {@link sizedTreeOf} and as the kind's `filesOf`. @example measuredFiles({ root: 'src' }, ['src/a.ts', 'b.ts']) // => ['src/a.ts'] */
const measuredFiles = ({ root, leaveOut = [] }, paths) => paths.filter(path => liesIn(path, folderOf(root)) && !leaveOut.some(left => liesIn(path, folderOf(left))));
/** Gives a folder the file or the folder at the start of a path in it, made when it is new. Called by {@link holdersOf}. @example childOf(tree, 'src/a.ts', 'src') */
function childOf(folder, path, name) {
  if (!folder.children.has(name)) folder.children.set(name, { name, path, paths: [path], size: 0, files: 0, children: new Map() });
  return folder.children.get(name);
}
/** The folders above a file and the file itself, from the root of the tree on, each made when it is new. Called by {@link sizedTreeOf}. @example holdersOf(tree, 'src/a.ts').length // => 2 */
function holdersOf(tree, path) {
  const holders = [tree];
  for (const name of path.slice(tree.path ? tree.path.length + 1 : 0).split('/')) {
    const holder = holders.at(-1);
    holders.push(childOf(holder, holder.path ? `${holder.path}/${name}` : name, name));
  }
  return holders;
}
/** Puts a folder that holds one thing alone together with it, as “main/java”, and orders the rest by size. Called by {@link sizedTreeOf}. @example settled(node).children[0].size // the largest */
function settled(node) {
  const children = [...node.children.values()].map(settled).sort((one, other) => other.size - one.size || (one.path < other.path ? -1 : 1));
  if (children.length !== 1 || node.name === undefined) return { ...node, children };
  const [only] = children;
  return { ...only, name: `${node.name}/${only.name}`, paths: [...node.paths, ...only.paths] };
}
/**
 * Counts the lines or the files of every folder below the root.
 * Called by {@link checkTreemap} and {@link drawTreemap}.
 * @returns The root: each folder and file has `name`, `path` with the folders it stands for (`paths`), `size`, `files` and its `children`, the largest first.
 * @example sizedTreeOf({ root: 'src', measure: 'files' }, read).size // => 17
 */
function sizedTreeOf(record, read) {
  const root = folderOf(record.root), tree = { path: root, paths: [root], size: 0, files: 0, children: new Map() };
  for (const path of measuredFiles(record, read.paths)) {
    const size = record.measure === 'files' ? 1 : read.sourceOf(path).raw.length;
    for (const holder of holdersOf(tree, path)) { holder.size += size; holder.files += 1; }
  }
  return settled(tree);
}
/** Whether a node of the tree stands for a path. Called by {@link cellsOf} and {@link panelOf}. @example standsFor({ paths: ['src/main'] }, 'src/main') // => true */
const standsFor = (node, path) => node.paths.includes(path);
/** Whether a node is what the record names, or holds it. Called by {@link cellsOf} and {@link panelsOf}. @example leadsTo({ path: 'src', paths: ['src'] }, ['src/a.ts']) // => true */
const leadsTo = (node, named) => named.some(path => standsFor(node, path) || liesIn(path, node.path));
/** The things of a folder that get a cell of their own: the largest, and those that lead to one the record names; the rest are one cell together. Called by {@link panelsOf}. @returns `cells`, `rest` with the others' `size` and `count`. @example cellsOf(folder, []).cells.length // => 14 */
function cellsOf(folder, named) {
  const isLarge = (node, index) => index < MAP_LIMITS.cells && node.size >= folder.size * MAP_LIMITS.share;
  const cells = folder.children.filter((node, index) => node.size > 0 && (isLarge(node, index) || leadsTo(node, named)));
  const rest = folder.children.filter(node => !cells.includes(node));
  return { cells, rest: { count: rest.length, size: rest.reduce((sum, { size }) => sum + size, 0) } };
}
/**
 * Lists the folders a reader can open, the root first, then the largest of each level down to the record's depth.
 * Called by {@link checkTreemap} and {@link drawTreemap}.
 * @returns For each its `folder`, `cells`, `rest`, its `level` from 1 on and the place of the folder it is opened from (`holder`).
 * @example panelsOf(tree, { depth: 1, parts: [] }).length // => 1
 */
function panelsOf(tree, { depth, parts = [] }) {
  const named = parts.map(({ part }) => folderOf(part)), panels = [{ folder: tree, level: 1, holder: undefined }];
  // A list that grows while it is read: each folder adds those it holds.
  for (const [index, panel] of panels.entries()) {
    Object.assign(panel, cellsOf(panel.folder, named));
    const isOpened = node => node.children.length > 1 && (panels.length < MAP_LIMITS.folders || leadsTo(node, named));
    if (panel.level < depth) for (const node of panel.cells) if (isOpened(node)) panels.push({ folder: node, level: panel.level + 1, holder: index });
  }
  return panels;
}
/** The place of the folder in which a part has its cell. Called by {@link checkTreemap} and {@link drawNamedParts}. @returns The place among the panels, or -1. @example panelOf(panels, 'src/core') // => 0 */
const panelOf = (panels, path) => panels.findIndex(({ cells }) => cells.some(node => standsFor(node, path)));

/** Checks what a Treemap leaves out, and that something is left. Called by {@link checkTreemap}. @returns Whether the rest can be drawn. @example checkMeasured({ root: 'lib' }, read, report) // notes "root: “lib” holds no file of the source index …" */
function checkMeasured(record, read, report) {
  const below = measuredFiles({ root: record.root }, read.paths), found = report.problems.length;
  if (!below.length) return report.add('root', `“${excerptOf(record.root)}” holds no file of the source index (includedSources); name a folder that does, or “.” for the project.`);
  (record.leaveOut ?? []).forEach((left, index) => { if (!below.some(path => liesIn(path, folderOf(left)))) report.add(`leaveOut[${index}]`, `“${excerptOf(left)}” holds no file below the root.`); });
  if (!measuredFiles(record, read.paths).length) report.add('leaveOut', 'leaves no file to measure.');
  return report.problems.length === found;
}
/** Checks one part a Treemap names: that it stands in the map, and that its cited line stands in it. Called by {@link checkTreemap}. @example checkNamedPart(part, 'parts[0]', { record, panels }, read, report) */
function checkNamedPart(part, place, { record, panels }, read, report) {
  const path = folderOf(part.part), isMeasured = measuredFiles(record, read.paths).some(file => liesIn(file, path));
  if (!isMeasured || path === folderOf(record.root)) return report.add(`${place}.part`, `“${excerptOf(part.part)}” is no folder and no file the map measures below “${record.root}”.`);
  if (!liesIn(part.path, path)) report.add(`${place}.path`, `“${excerptOf(part.path)}” does not lie in “${excerptOf(part.part)}”; cite a line of the part itself.`);
  checkCitation(part, place, read, report);
  if (panels && panelOf(panels, path) === -1) report.add(`${place}.part`, `“${excerptOf(part.part)}” has no cell at depth ${record.depth}; ${record.depth < 3 ? 'raise depth, or ' : ''}name the folder that holds it.`);
}
/** Checks what the fields of a Treemap say together. Called once every field has its form. @example checkTreemap(record, read, report) */
function checkTreemap(record, read, report) {
  if (!checkMeasured(record, read, report)) return;
  const tree = sizedTreeOf(record, read);
  if (!tree.size) return report.add('measure', 'the files hold no line; measure “files”.');
  const panels = panelsOf(tree, record), seen = new Set();
  record.parts?.forEach((part, index) => {
    if (seen.has(folderOf(part.part))) report.add(`parts[${index}].part`, `“${excerptOf(part.part)}” is named twice.`);
    seen.add(folderOf(part.part));
    checkNamedPart(part, `parts[${index}]`, { record, panels }, read, report);
  });
}

/** The least even cell of a row of them: how many times one side is longer than the other. Called by {@link rowLengthOf}. @example unevennessOf([100], 100, 10) // => 1 */
const unevennessOf = (areas, sum, side) => Math.max(...areas.map(area => Math.max(side * side * area / (sum * sum), sum * sum / (side * side * area))));
/** How many of the next cells make a row whose cells are nearest to squares. Called by {@link tiled}. @example rowLengthOf([6, 6, 4], 4) // => 2 */
function rowLengthOf(areas, side) {
  let count = 1, sum = areas[0], best = unevennessOf(areas.slice(0, 1), sum, side);
  while (count < areas.length) {
    const next = unevennessOf(areas.slice(0, count + 1), sum + areas[count], side);
    if (next > best) break;
    best = next;
    sum += areas[count];
    count += 1;
  }
  return count;
}
/**
 * Fills a box with one cell for each size, each as large as its share and as near to a square as its neighbours let it (Bruls, Huizing and van Wijk, “Squarified Treemaps”, 2000).
 * Called by {@link drawMap}.
 * @param sizes - The sizes, the largest first.
 * @param box - `x`, `y`, `width` and `height`.
 * @returns A box for each size.
 * @example tiled([1, 1], { x: 0, y: 0, width: 4, height: 2 }) // => [{ x: 0, y: 0, width: 2, height: 2 }, { x: 2, y: 0, width: 2, height: 2 }]
 */
function tiled(sizes, box) {
  const whole = sizes.reduce((sum, size) => sum + size, 0), scale = box.width * box.height / whole;
  const boxes = [];
  let { x, y, width, height } = box, areas = sizes.map(size => size * scale);
  while (areas.length) {
    const isWide = width >= height, side = isWide ? height : width, row = areas.slice(0, rowLengthOf(areas, side));
    const thick = row.reduce((sum, area) => sum + area, 0) / side;
    let along = 0;
    for (const area of row) {
      boxes.push(isWide ? { x, y: y + along, width: thick, height: area / thick } : { x: x + along, y, width: area / thick, height: thick });
      along += area / thick;
    }
    if (isWide) { x += thick; width -= thick; } else { y += thick; height -= thick; }
    areas = areas.slice(row.length);
  }
  return boxes;
}
/** A number of a drawing with two decimals at most. @example rounded(3.14159) // => 3.14 */
const rounded = number => Number(number.toFixed(2));
/** The place of a box in the map: across as a share of its width, down in pixels. Called by {@link drawMap}. @example placed({ x: 320, y: 0, width: 64, height: 40 }) // => { x: '50%', y: 0, width: '10%', height: 40 } */
const placed = ({ x, y, width, height }) => ({ x: `${rounded(x / MAP.width * 100)}%`, y: rounded(y), width: `${rounded(width / MAP.width * 100)}%`, height: rounded(height) });
/** The width of a text in CSS pixels, near enough to keep it inside its cell; a sign of Chinese, Japanese or Korean takes two. Called by {@link fitClassOf} and {@link drawLabel}. @example widthOf('core') // => 26 */
const widthOf = text => [...text].reduce((sum, sign) => sum + (sign >= '\u1100' ? 2 : 1), 0) * LABEL.character;
/** The class of a label by the narrowest page in which it fits its cell; one that never fits is left out, and the list below the map has it. Called by {@link drawLabel}. @example fitClassOf('core', { width: 320, height: 40 }) // => 'xc-fit-0' */
function fitClassOf(text, { width, height }) {
  const needed = (widthOf(text) + LABEL.margin) / (width / MAP.width) / 16, fit = FIT_WIDTHS.findIndex(width => width >= needed);
  return height < MAP.head - 4 || fit === -1 ? undefined : `xc-fit-${fit}`;
}
/** Draws a label into a cell, for the pages in which it fits, behind what stands before it in the same line. Called by {@link drawMap}. @returns The text, or undefined. @example drawLabel('core', box, 15, '1 ') */
function drawLabel(text, box, down, before = '') {
  const fit = down > box.height - 3 ? undefined : fitClassOf(before + text, box);
  return fit && element('text', { class: fit, x: placed(box).x, dx: 5 + widthOf(before), y: rounded(box.y + down) }, text);
}
/** The outline of a cell the record describes. Called by {@link drawMap} and {@link drawInner}. @returns One element, or none for another cell. @example outlineOf(node, box, ['src/core']).length // => 1 */
const outlineOf = (node, box, named) => named.some(path => standsFor(node, path)) ? [element('rect', { class: 'xc-told', ...placed(box) })] : [];
/** Draws a cell with its number, and its name and size where they fit. A folder with enough room shows what is in it. Called by {@link drawMap}. @example drawCell(node, box, { index: 0, opens: 2, named: [] }) */
function drawCell(node, box, { index, opens, named }) {
  const inner = opens !== undefined && box.width * box.height >= MAP.width * MAP.height * MAP_LIMITS.innerArea ? drawInner(node, box, { opens, named }) : [];
  const amount = inner.length ? undefined : drawLabel(node.size.toLocaleString('en-US'), box, 31);
  return [
    element('rect', { class: opens === undefined ? 'xc-cell' : 'xc-cell xc-opens', ...placed(box), 'data-go': opens }), ...inner,
    drawLabel(String(index + 1), box, 15), drawLabel(node.name, box, 15, `${index + 1} `), amount,
  ];
}
/** Draws what a folder holds into its cell, below its name, with the names that fit. Called by {@link drawCell}. @example drawInner(folder, box, { opens: 2, named: [] }) */
function drawInner(folder, { x, y, width, height }, { opens, named }) {
  const nodes = folder.children.slice(0, MAP_LIMITS.inner).filter(({ size }) => size > 0), others = folder.size - nodes.reduce((sum, { size }) => sum + size, 0);
  const boxes = tiled(others > 0 ? [...nodes.map(({ size }) => size), others] : nodes.map(({ size }) => size), { x: x + 2, y: y + MAP.head, width: width - 4, height: height - MAP.head - 2 });
  return [
    ...nodes.flatMap((node, index) => [element('rect', { class: 'xc-inner xc-opens', ...placed(boxes[index]), 'data-go': opens }), drawLabel(node.name, boxes[index], 14)]),
    ...nodes.flatMap((node, index) => outlineOf(node, boxes[index], named)),
  ];
}
/** Draws the map of an opened folder. It is hidden from a screen reader, which reads the same in the list below. Called by {@link drawPanel}. @example drawMap(panel, 0, panels, ['src/core']) */
function drawMap({ cells, rest }, at, panels, named) {
  const boxes = tiled(rest.size ? [...cells.map(({ size }) => size), rest.size] : cells.map(({ size }) => size), { x: 0, y: 0, width: MAP.width, height: MAP.height });
  return element('svg', { class: 'xc-map', 'aria-hidden': 'true' },
    cells.flatMap((node, index) => drawCell(node, boxes[index], { index, opens: openedBy(panels, at, node), named })),
    rest.size ? [element('rect', { class: 'xc-cell xc-small', ...placed(boxes.at(-1)) }), drawLabel(`${rest.count} smaller`, boxes.at(-1), 15)] : undefined,
    // Last, so no neighbour lies over the outline of a cell the record describes.
    cells.flatMap((node, index) => outlineOf(node, boxes[index], named)));
}
/** The place of the panel a cell opens. Called by {@link drawMap} and {@link drawPanel}. @returns Undefined for a cell that opens none. @example openedBy(panels, 0, node) // => 2 */
const openedBy = (panels, holder, node) => { const at = panels.findIndex(panel => panel.holder === holder && panel.folder === node); return at === -1 ? undefined : at; };
/** A share in whole percent; a part is never said to be nothing or all. Called by {@link amountText}. @example shareText(1, 400) // => 'under 1%' */
function shareText(size, whole) {
  const share = size / whole * 100;
  if (share > 0 && share < 1) return 'under 1%';
  return share > 99 && share < 100 ? 'over 99%' : `${Math.round(share)}%`;
}
/** A size with what it counts and its share. Called by {@link drawPanel} and {@link drawNamedParts}. @example amountText(120, 480, 'lines') // => '120 lines, 25%' */
const amountText = (size, whole, measure) => `${counted(size, measure.slice(0, -1))}, ${shareText(size, whole)}`;
/** The name of a folder in a sentence. Called by {@link drawPanel} and {@link drawNamedParts}. @example titleOf({ path: '' }) // => 'the project' */
const titleOf = ({ path }) => path === '' ? 'the project' : `${path}/`;
/** Names what has no cell of its own, each with its size, behind a line that counts it: a folder can hold hundreds, so they stand folded in one text. A page without the script opens it too. Called by {@link drawPanel}. @example drawSmaller([{ name: 'a.ts', size: 12, children: [] }]) // draws "1 smaller" and behind it "a.ts 12" */
const drawSmaller = nodes => element('details', { class: 'xc-smaller' }, element('summary', {}, `${nodes.length} smaller`),
  nodes.map(({ name, size, children }) => `${name}${children.length ? '/' : ''} ${size.toLocaleString('en-US')}`).join(' · '));
/** Draws an opened folder: its sum, its map, and the list of what is in it with every size. Called by {@link drawTreemap}. @example drawPanel(panel, 0, panels, record) */
function drawPanel(panel, at, panels, { measure, parts = [] }) {
  const { folder, cells, rest, holder } = panel, named = parts.map(({ part }) => folderOf(part));
  const sum = measure === 'files' ? counted(folder.files, 'file') : `${counted(folder.size, 'line')} in ${counted(folder.files, 'file')}`;
  const drawName = node => { const opens = openedBy(panels, at, node), name = wrappable(node.children.length ? `${node.name}/` : node.name); return opens === undefined ? element('span', {}, name) : element('span', { class: 'xp-press', 'data-press': true, 'data-go': opens }, element('span', {}, name)); };
  return element('div', { class: 'xc-panel', 'data-panel': at, 'data-holder': holder, hidden: at > 0 || undefined },
    element('p', { class: 'xc-folder' }, element('strong', {}, folder.path === '' ? 'Whole project' : wrappable(titleOf(folder))), ` ${sum}`), drawMap(panel, at, panels, named),
    element('ol', { class: 'xc-sizes' }, cells.map((node, index) => element('li', {}, markOf(index), ' ', drawName(node), ' ', element('span', { class: 'xc-amount' }, amountText(node.size, folder.size, measure)))),
      rest.count ? element('li', {}, element('b', { class: 'xp-mark' }, '…'), ' ', drawSmaller(folder.children.filter(node => !cells.includes(node))), ' ', element('span', { class: 'xc-amount' }, amountText(rest.size, folder.size, measure))) : undefined));
}
/** Draws the parts the record names: size, words and proof. One in a folder that has to be opened opens it. Called by {@link drawTreemap}. @example drawNamedParts(record, tree, panels, read) */
function drawNamedParts({ parts, measure }, tree, panels, read) {
  return element('ul', { class: 'xc-named' }, parts.map(part => {
    const path = folderOf(part.part), at = panelOf(panels, path), node = panels[at].cells.find(cell => standsFor(cell, path)), name = wrappable(part.part);
    return element('li', {}, at ? element('span', { class: 'xp-press', 'data-press': true, 'data-go': at }, element('b', {}, name)) : element('b', {}, name),
      ' ', element('span', { class: 'xc-amount' }, `${amountText(node.size, tree.size, measure)} of ${titleOf(tree)}`), ' ', element('span', {}, part.text), ' ', element('span', { class: 'xp-at' }, placeLink(read, part)), reasoningOf(part));
  }));
}
/** Draws a Treemap: the opened folder with the root first, the parts the record names, and what was left out. Called for its records. @example drawTreemap(record, read) */
function drawTreemap(record, read) {
  const tree = sizedTreeOf(record, read), panels = panelsOf(tree, record), { leaveOut = [] } = record;
  return [
    panels.length > 1 ? element('p', { class: 'xp-bar', 'data-control': true, hidden: true }, element('button', { type: 'button', 'data-back': true }, 'Back'), element('span', { class: 'xc-hint' }, 'Press a folder to open it.')) : undefined,
    panels.map((panel, at) => drawPanel(panel, at, panels, record)), record.parts && drawNamedParts(record, tree, panels, read),
    element('p', { class: 'xp-at' }, `Counted by Codebook in the indexed source${leaveOut.length ? `, without ${leaveOut.join(', ')}` : ''}.`),
  ];
}

// ---- The page script: it operates what is printed and builds nothing from a text ----

/** Switches a Before / After Toggle between its two versions; nothing around the changed lines moves. Called by {@link startComparisons}. @returns Whether the printed figure is one the script may operate. @example operateVersions(figure) // => true */
function operateVersions(figure) {
  const button = figure.querySelector('button[data-flip]'), names = { before: 'Before', after: 'After' };
  if (!holdsParts(figure, ['[data-said]', 'button[data-flip]', '.xc-was .xc-claim', '.xc-is .xc-claim'])) return false;
  const show = side => {
    figure.dataset.side = side;
    button.setAttribute('aria-label', `Before or After: ${names[side]} is shown`);
  };
  button.addEventListener('click', () => {
    show(figure.dataset.side === 'after' ? 'before' : 'after');
    const claim = figure.querySelector(figure.dataset.side === 'after' ? '.xc-is .xc-claim' : '.xc-was .xc-claim');
    figure.querySelector('[data-said]').textContent = `${names[figure.dataset.side]}: ${claim.textContent}`;
  });
  // The indexed version comes first, so nobody takes a line that is gone for one of today.
  show('after');
  return true;
}
/** Unfolds and folds the unchanged lines around each part of a Literate Diff. Called by {@link startComparisons}. @returns Whether the printed figure is one the script may operate. @example operateParts(figure) // => true */
function operateParts(figure) {
  const texts = [...figure.querySelectorAll('[data-press]')], parts = [...figure.querySelectorAll('.xc-parts > li')];
  if (!holdsParts(figure, ['[data-said]']) || !texts.every(text => parts[text.dataset.go]?.contains(text))) return false;
  for (const button of texts.map(toButton)) {
    const lines = parts[button.dataset.go].querySelectorAll('[data-fold]');
    button.setAttribute('aria-expanded', 'false');
    button.addEventListener('click', () => {
      const isOpen = button.getAttribute('aria-expanded') === 'false';
      button.setAttribute('aria-expanded', String(isOpen));
      for (const line of lines) line.hidden = !isOpen;
      figure.querySelector('[data-said]').textContent = `Part ${Number(button.dataset.go) + 1}: ${button.textContent} ${isOpen ? 'shown' : 'folded'}.`;
    });
  }
  return true;
}
/** Reads the printed cells of a Comparison Matrix. Called by {@link operateMatrix}. @returns The rows of cells, or undefined when one lacks a cell or a value. @example matrixCellsOf(figure, 3).length // => 5 */
function matrixCellsOf(figure, count) {
  const rows = [...figure.querySelectorAll('tbody tr')].map(row => [...row.querySelectorAll('[data-value]')]);
  const isWhole = cells => cells.length === count && cells.every(cell => /^\d+$/.test(cell.dataset.value));
  return rows.length && rows.every(isWhole) ? rows : undefined;
}
/** The columns of a Comparison Matrix that fit what the reader chose: the pressed values, and two or more names. A name whose column a value took out of sight does not count until it is back. Called by {@link operateMatrix}. @returns For each column whether it is shown. @example fittingColumns(cells, 3, new Set(), new Map()) // => [true, true, true] */
function fittingColumns(cells, count, picked, wanted) {
  const isWanted = column => [...wanted].every(([row, value]) => cells[row][column].dataset.value === value);
  const isPicking = [...picked].filter(isWanted).length > 1;
  return Array.from({ length: count }, (_nothing, column) => (!isPicking || picked.has(column)) && isWanted(column));
}
/** Shows the chosen columns of a Comparison Matrix, and marks the rows in which they differ. Called by {@link operateMatrix}. @returns In how many rows they differ. @example showColumns(cells, columns, [true, false, true]) // => 2 */
function showColumns(cells, columns, shown) {
  const isNarrowed = shown.includes(false);
  columns.forEach((column, index) => { column.hidden = !shown[index]; });
  return cells.filter(row => {
    row.forEach((cell, index) => { cell.hidden = !shown[index]; });
    const isDifferent = new Set(row.filter((_cell, index) => shown[index]).map(cell => cell.dataset.value)).size > 1;
    row[0].parentElement.classList.toggle('xc-differs', isNarrowed && isDifferent);
    return isDifferent;
  }).length;
}
/** Says what a Comparison Matrix shows now. Called by {@link operateMatrix}. @example matrixSentence(['a', 'b'], 4, 3, 5) // => '2 of 4 shown: a, b. They differ in 3 of 5 rows.' */
function matrixSentence(names, count, differing, rows) {
  return `${names.length} of ${count} shown: ${names.join(', ')}.${names.length > 1 ? ` They differ in ${differing} of ${rows} rows.` : ''}`;
}
/** Narrows a Comparison Matrix: to the things that share a pressed value, or to those whose names are pressed. Called by {@link startComparisons}. @returns Whether the printed figure is one the script may operate. @example operateMatrix(figure) // => true */
function operateMatrix(figure) {
  const heads = [...figure.querySelectorAll('[data-pick]')], cells = matrixCellsOf(figure, heads.length);
  if (!cells || !isCounted(heads, 'pick') || !holdsParts(figure, ['[data-said]', '[data-count]', 'button[data-all]'])) return false;
  const picked = new Set(), wanted = new Map(), columns = heads.map(head => head.closest('th')), all = figure.querySelector('button[data-all]');
  const picks = heads.map(toButton), values = cells.map(row => row.map(cell => cell.querySelector('[data-want]')).map(text => text && toButton(text)));
  const show = () => {
    const shown = fittingColumns(cells, heads.length, picked, wanted), differing = showColumns(cells, columns, shown);
    picks.forEach((button, column) => button.setAttribute('aria-pressed', String(picked.has(column))));
    values.forEach((row, index) => row.forEach((button, column) => button?.setAttribute('aria-pressed', String(wanted.get(index) === cells[index][column].dataset.value))));
    // The end keeps the keyboard's place: a disabled button would lose it.
    all.setAttribute('aria-disabled', String(!picked.size && !wanted.size));
    const names = picks.filter((_button, column) => shown[column]).map(button => button.textContent);
    figure.querySelector('[data-count]').textContent = `${names.length} of ${heads.length}`;
    return matrixSentence(names, heads.length, differing, cells.length);
  };
  const operate = (button, choose) => button?.addEventListener('click', () => { choose(); figure.querySelector('[data-said]').textContent = show(); });
  picks.forEach((button, column) => operate(button, () => { if (!picked.delete(column)) picked.add(column); }));
  values.forEach((row, index) => row.forEach((button, column) => operate(button, () => {
    const { value } = cells[index][column].dataset;
    if (wanted.get(index) === value) wanted.delete(index);
    else wanted.set(index, value);
  })));
  operate(all, () => { picked.clear(); wanted.clear(); });
  show();
  return true;
}
/** Whether every folder of a printed Treemap leads back to an earlier one, and every part that opens one finds it. Called by {@link operateMap}. @example isWholeMap(figure, panels) // => true */
function isWholeMap(figure, panels) {
  const isHeld = (panel, index) => index === 0 || Number(panel.dataset.holder) < index;
  return isCounted(panels, 'panel') && panels.every(isHeld) && [...figure.querySelectorAll('[data-go]')].every(part => Number(part.dataset.go) in panels);
}
/** Opens the folders of a Treemap and goes back. Called by {@link startComparisons}. @returns Whether the printed figure is one the script may operate. @example operateMap(figure) // => true */
function operateMap(figure) {
  const panels = [...figure.querySelectorAll('[data-panel]')];
  if (!holdsParts(figure, ['[data-said]']) || !isWholeMap(figure, panels)) return false;
  // A map without a folder to open is read as it is.
  if (panels.length === 1) return true;
  if (!holdsParts(figure, ['button[data-back]'])) return false;
  const back = figure.querySelector('button[data-back]');
  let current = 0;
  const show = index => {
    // The pressed name goes with its folder, so the keyboard goes on at the way back.
    const isLeft = index !== current && panels[current].contains(figure.ownerDocument.activeElement);
    current = index;
    panels.forEach((panel, at) => { panel.hidden = at !== index; });
    back.setAttribute('aria-disabled', String(index === 0));
    if (isLeft) back.focus();
  };
  const go = index => {
    show(index);
    figure.querySelector('[data-said]').textContent = `Shown: ${panels[index].querySelector('.xc-folder').textContent}`;
  };
  for (const text of figure.querySelectorAll('[data-press]')) toButton(text);
  for (const part of figure.querySelectorAll('[data-go]')) part.addEventListener('click', () => go(Number(part.dataset.go)));
  back.addEventListener('click', () => { if (current) go(Number(panels[current].dataset.holder)); });
  show(0);
  return true;
}
/**
 * Makes the figures of this family operable. A figure is taken over only when what is printed has the form its kind needs, read again here; any other stays as printed and readable, and one that fails to start stops no other.
 * Runs once at the end of a page that has them, as the last line of this family’s script.
 * @param root - The document.
 * @example startComparisons(document)
 */
function startComparisons(root) {
  const kinds = { 'before-after-toggle': operateVersions, 'literate-diff': operateParts, 'comparison-matrix': operateMatrix, treemap: operateMap };
  for (const [kind, start] of Object.entries(kinds)) for (const figure of root.querySelectorAll(`figure[data-explainer=${kind}]`)) {
    try { if (!start(figure)) continue; } catch { continue; }
    figure.dataset.live = '';
    for (const control of figure.querySelectorAll('[data-control]')) control.hidden = false;
  }
}
/** Every function of the page script, each written so that it needs only the others of this list and the page. */
const PAGE_FUNCTIONS = [isCounted, holdsParts, toButton, operateVersions, operateParts, matrixCellsOf, fittingColumns, showColumns, matrixSentence, operateMatrix, isWholeMap, operateMap, startComparisons];

// ---- Style ----

/** The style of the four kinds, in the colours, sizes and spacing of the Wiki's shell, without motion. A line that changed has a sign and a bar beside its colour. */
const COMPARING_STYLES = `
.xc-diff .xp-line{padding-left:4.4rem}.xc-diff :is(del,ins){text-decoration:none}.xc-diff :is(del,ins)::after{position:absolute;top:0;left:3.1rem;font-weight:700}.xc-diff del::after{content:"−"}.xc-diff ins::after{content:"+"}
.xc-diff del{background:color-mix(in srgb,var(--changed) 13%,transparent);box-shadow:inset 3px 0 var(--changed)}.xc-diff ins{background:color-mix(in srgb,var(--current) 13%,transparent);box-shadow:inset 3px 0 var(--current)}
.xc-was,.xc-is{display:block}.xc-gap{display:none}[data-live] .xc-swap{display:grid}[data-live] .xc-swap>*{grid-area:1/1;min-width:0}[data-side=after] .xc-was,[data-side=before] .xc-is{visibility:hidden}[data-side=before] .xp-line[data-was]::before{content:attr(data-was)}
[data-live] .xc-gap{display:block;padding-left:4.4rem;color:var(--muted);font-style:italic}[data-live] .xc-diff .xc-was:has(del){background:color-mix(in srgb,var(--changed) 13%,transparent);box-shadow:inset 3px 0 var(--changed)}[data-live] .xc-diff .xc-is:has(ins){background:color-mix(in srgb,var(--current) 13%,transparent);box-shadow:inset 3px 0 var(--current)}[data-live] .xc-swap :is(del,ins){background:none;box-shadow:none}
.codebook-explainer .xc-flip{display:inline-flex;gap:2px;padding:2px}.xc-flip span{padding:.15rem .8rem;border-radius:4px;color:var(--muted)}[data-side=before] .xc-flip span:first-child,[data-side=after] .xc-flip span:last-child{background:var(--link);color:var(--bg);font-weight:600}
@media print{[data-live] .xc-swap{display:block}[data-live] :is(.xc-was,.xc-is){visibility:visible}[data-live] .xc-gap{display:none}}
.xc-parts>li{padding:.7rem 0 .3rem;border-top:1px solid var(--border)}.wiki-article .codebook-explainer .xc-title{margin-top:0}.xc-unfold{width:auto;font-size:.75rem;color:var(--muted)}.codebook-explainer button.xc-unfold{width:auto;padding:.1rem .4rem;gap:0}button.xc-unfold::before{content:"▸";width:1rem}button.xc-unfold[aria-expanded=true]::before{content:"▾"}
.xc-rest{margin-top:.5rem;padding-top:.3rem;border-top:1px solid var(--border);font-size:.8rem;color:var(--muted)}.xc-rest ul{margin:.2rem 0;padding-left:1.2rem}
.xc-bar{flex-wrap:wrap}.xc-hint{font-size:.8rem;color:var(--muted)}.codebook-explainer .xc-matrix td:last-child{min-width:0}.codebook-explainer .xc-matrix td{min-width:7.5rem}.xc-matrix .xp-press{display:inline}.codebook-explainer .xc-matrix button.xp-press{width:auto;text-decoration:underline dotted;text-underline-offset:3px}.codebook-explainer .xc-matrix button[aria-pressed=true]{background:var(--lit);text-decoration:none;box-shadow:0 0 0 3px var(--lit)}.xc-matrix button[aria-pressed=true]::before{content:"✓ "}
.xc-matrix th[scope=row]{position:sticky;left:0;z-index:1;min-width:6rem;background:var(--bg);font-weight:600}.xc-matrix tr.xc-differs th::before{content:"≠ ";color:var(--link)}.xc-of{display:none}
.wiki-article .codebook-explainer .xc-folder{margin-bottom:.3rem}.codebook-explainer .xc-map{display:block;width:100%;height:${MAP.height}px;max-height:none;margin:0 0 .5rem}
.xc-cell{fill:color-mix(in srgb,var(--link) 13%,var(--panel));stroke:var(--bg);stroke-width:2}.xc-inner{fill:color-mix(in srgb,var(--link) 24%,var(--panel));stroke:var(--bg);stroke-width:1}.xc-small{fill:var(--panel-2)}.xc-told{fill:none;stroke:var(--link);stroke-width:3;pointer-events:none}[data-live] .xc-opens{cursor:pointer}[data-live] .xc-opens:hover{stroke:var(--link)}
.xc-map text{display:none;fill:var(--text);font:12px system-ui,sans-serif;pointer-events:none}${FIT_WIDTHS.map((width, index) => `@container (min-width:${width}rem){.xc-map .xc-fit-${index}{display:inline}}`).join('')}
.xc-sizes{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(17rem,100%),1fr));gap:.1rem 1.6rem}.xc-sizes li{display:flex;gap:.5rem;align-items:baseline}.xc-sizes li>:nth-child(2){flex:1;min-width:0;overflow-wrap:anywhere}.codebook-explainer .xc-sizes button.xp-press{padding:0;text-decoration:underline dotted;text-underline-offset:3px}.xc-smaller{overflow-wrap:anywhere}.xc-smaller summary{color:var(--link)}.xc-amount{font-size:.8rem;color:var(--muted);font-variant-numeric:tabular-nums}
.wiki-article .codebook-explainer .xc-named{list-style:none;margin:.7rem 0 .4rem;padding:0;display:grid;gap:.5rem}.xc-named li{padding-left:.7rem;border-left:3px solid var(--link);display:flex;flex-wrap:wrap;gap:0 .6rem;align-items:baseline}.xc-named li>:nth-child(3),.xc-named li>.xp-why{flex-basis:100%;margin:0}.codebook-explainer .xc-named button.xp-press{width:auto;padding:0;text-decoration:underline dotted;text-underline-offset:3px}
@container (min-width:60rem){.xc-parts>li{display:grid;grid-template-columns:minmax(0,2fr) minmax(0,3fr);gap:0 1.4rem}}
@container (max-width:32rem){.xc-matrix,.xc-matrix :is(tbody,tr,th,td){display:block}.xc-matrix thead{display:block}.xc-matrix thead tr{display:flex;flex-wrap:wrap;gap:.2rem 1rem}.codebook-explainer .xc-matrix thead .xp-at{display:inline;margin-left:.4rem}.xc-matrix thead th:first-child{display:none}.wiki-article .codebook-explainer .xc-matrix :is(th,td){min-width:0;padding:.1rem 0;border:0}.xc-matrix tbody tr{padding:.4rem 0;border-top:1px solid var(--border)}.xc-of{display:inline;margin-right:.4rem;color:var(--muted)}.codebook-explainer .xc-matrix td .xp-at{display:inline;margin-left:.4rem}}
`.trim();

// ---- The family ----

/** The path a file had at the earlier commit, where it was another. */
const OLD_PATH_FIELD = { oldPath: optional(textOf(TEXT_LIMITS.path)) };
/** The earlier versions a record or a part of it needs: with an earlier path the present one too, which must not have stood there ({@link renameProblemOf}). Called by `earlierOf` of the kinds that compare versions. @example earlierFilesOf('3f2a91c', { path: 'a.ts' }) // => [{ commit: '3f2a91c', path: 'a.ts' }] */
const earlierFilesOf = (commit, { path, oldPath = path }) => [...new Set([oldPath, path])].map(asked => ({ commit, path: asked }));
/** Ends the drawing of a kind with the sentence for a page without its script and the place where the script speaks. Used in {@link COMPARING_KINDS}. @example withEnd(drawTreemap)(record, read) */
const withEnd = draw => (record, read) => [...draw(record, read), ...drawnEnd()];
/** The kinds of this family by their name on the Explainer Pattern page. */
const COMPARING_KINDS = new Map([
  ['before-after-toggle', {
    fields: {
      commit: commitHash, ...OLD_PATH_FIELD, code: objectOf({ path: textOf(TEXT_LIMITS.path), line: lineNumber, endLine: lineNumber }),
      before: textOf(TEXT_LIMITS.text), after: textOf(TEXT_LIMITS.text), ...INFERRED_FIELD,
    },
    earlierOf: ({ commit, code, oldPath }) => earlierFilesOf(commit, { path: code.path, oldPath }),
    check: checkBeforeAfterToggle, draw: withEnd(drawBeforeAfterToggle),
  }],
  ['literate-diff', {
    fields: {
      commit: commitHash,
      parts: listOf(1, ANY_NUMBER, { title: textOf(TEXT_LIMITS.title), text: textOf(TEXT_LIMITS.text), change: oneOf(Object.keys(CHANGES)), ...CITED_FIELDS, endLine: optional(lineNumber), ...OLD_PATH_FIELD, ...INFERRED_FIELD }),
    },
    earlierOf: ({ commit, parts }) => parts.flatMap(part => earlierFilesOf(commit, part)),
    check: checkLiterateDiff, draw: withEnd(drawLiterateDiff),
  }],
  ['comparison-matrix', {
    fields: {
      things: listOf(2, ANY_NUMBER, { id: identifier, label: textOf(TEXT_LIMITS.name), ...CITED_FIELDS, endLine: optional(lineNumber) }),
      rows: listOf(1, ANY_NUMBER, {
        property: textOf(TEXT_LIMITS.name),
        cells: listOf(2, ANY_NUMBER, { thing: identifier, value: optional(textOf(TEXT_LIMITS.text)), ...PLACE_FIELDS, absent: optional(textOf(TEXT_LIMITS.piece)), ...INFERRED_FIELD }),
      }),
    },
    check: checkComparisonMatrix, draw: withEnd(drawComparisonMatrix),
  }],
  ['treemap', {
    fields: {
      root: textOf(TEXT_LIMITS.path), measure: oneOf(['lines', 'files']), depth: oneOf([1, 2, 3]),
      parts: optional(listOf(1, ANY_NUMBER, { part: textOf(TEXT_LIMITS.path), text: textOf(TEXT_LIMITS.text), ...CITED_FIELDS, ...INFERRED_FIELD })),
      leaveOut: optional(listForm(1, ANY_NUMBER, textOf(TEXT_LIMITS.path))),
    },
    filesOf: (record, paths) => record.measure === 'lines' ? measuredFiles(record, paths) : [],
    check: checkTreemap, draw: withEnd(drawTreemap),
  }],
]);
/** The family as `explainer-families.mjs` lists it. */
export const COMPARING = {
  module: 'explainer-comparing.mjs', reference: 'explainer-comparing.md', since: 3,
  kinds: COMPARING_KINDS, styles: COMPARING_STYLES, script: () => pageScriptOf([], PAGE_FUNCTIONS, 'startComparisons(document);'),
};
