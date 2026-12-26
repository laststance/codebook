/**
 * Compares the tracks of a Railroad Diagram with a regular expression of the source, so a figure never shows a form the source does not take.
 *
 * How: both become a net of places joined by signs, and one walk goes through the two at once, the shortest texts first. It ends when every pair of places was met, so an answer “the same” holds for every text of one line and not for some samples; a difference comes with the shortest text that shows it.
 * A sign outside of the first 65,536, such as 😀, is one sign for the tracks and two units for an expression without the flag u ({@link pairedKindsOf}). Tracks that differ from it by such signs alone are not called wrong, because no grammar can count as it does.
 * What it cannot decide it says: that, an expression that looks ahead or back, a grammar that names itself, two nets too large to walk within {@link WALK_LIMITS}.
 * Called by `explainer-reading.mjs` for the rules of a Railroad Diagram.
 */

/** Bounds of one comparison: the places of both nets, the pairs of places that are met, and the steps between them. */
const WALK_LIMITS = { places: 6_000, pairs: 6_000, steps: 3_000_000 };
/** The signs from one to another, as one text. Called for {@link LINE_SIGNS}. @example signsFrom(97, 99) // => 'abc' */
const signsFrom = (first, last) => String.fromCodePoint(...Array.from({ length: last - first + 1 }, (_no, index) => first + index));
/** Every sign a text of one line can hold and a field can take, those a reader tells apart at once first: the first of a kind is named in a refusal. Those that end a line are left out ({@link refuseUndecided}), and those that need two units are looked at by themselves ({@link pairedKindsOf}). */
const LINE_SIGNS = [...new Set([[97, 122], [48, 57], [65, 90], [33, 126], [32, 32], [9, 9], [160, 0x2027], [0x202a, 0x5fff], [0x6000, 0xbfff], [0xc000, 0xd7ff], [0xe000, 0xffff]].flatMap(([first, last]) => Array.from({ length: Math.ceil((last - first + 1) / 8_192) }, (_no, index) => signsFrom(first + index * 8_192, Math.min(last, first + (index + 1) * 8_192 - 1)))).join(''))].join('');

/** The first and the last sign that is written with two units, where the first units and the second ones begin, and how many there are of each. */
const PAIRED = { first: 0x10000, last: 0x10ffff, high: 0xd800, low: 0xdc00, halves: 1_024 };
/** The sign a refusal names where several would do, because a reader sees it. */
const SEEN_PAIR = 0x1f600;

/** Stops a comparison that cannot be decided, with the words for the reason. Called by the readers and the walk below. @example refuseUndecided('looks ahead or back, which no tracks can show') */
function refuseUndecided(reason) {
  throw Object.assign(new Error(reason), { isUndecided: true });
}

// ---- The regular expression as a tree, of the same kinds as a grammar ----

/** The parts a regular expression is written with. */
const EXPRESSION_PART = /(?<look>\(\?<?[=!])|(?<open>\((?:\?:|\?<[^>]*>)?(?!\?))|(?<sign>[)|^$])|(?<often>(?:[*+?]|\{\d+(?:,\d*)?\})\??)|(?<back>\\(?:[1-9]|k<))|(?<border>\\[bB])|(?<one>\[(?:\\[^]|[^\]\\])*\]|\\(?:u\{[\da-f]+\}|u[\da-f]{4}|x[\da-f]{2}|p\{[^}]*\}|c[a-z]|[^])|[^(\\])/iy;
/** Why a part of an expression cannot be compared with tracks. */
const UNDECIDED_PARTS = { look: 'looks ahead or back, which no tracks can show', back: 'asks for a text it has met before, which no tracks can show', border: 'asks for the border of a word, which Codebook does not compare' };
/** Cuts an expression into its parts. Called by {@link treeOfExpression}. @example expressionPartsOf('a+').map(({ text }) => text) // => ['a', '+'] */
function expressionPartsOf(source) {
  const parts = [];
  EXPRESSION_PART.lastIndex = 0;
  while (EXPRESSION_PART.lastIndex < source.length) {
    const found = EXPRESSION_PART.exec(source);
    if (!found) refuseUndecided('has a part Codebook does not compare');
    const [kind, text] = Object.entries(found.groups).find(([, value]) => value !== undefined);
    if (UNDECIDED_PARTS[kind]) refuseUndecided(UNDECIDED_PARTS[kind]);
    parts.push({ kind, text });
  }
  return parts;
}
/** How often a part of an expression stands: at least, at most. Called by {@link readOften}. @example timesOfSign('{2,}?') // => [2, Infinity] */
function timesOfSign(sign) {
  const [, least, comma, most] = /^\{(\d+)(,?)(\d*)\}/.exec(sign) ?? [];
  if (least === undefined) return { '*': [0, Infinity], '+': [1, Infinity], '?': [0, 1] }[sign[0]];
  return [Number(least), comma ? Number(most || Infinity) : Number(least)];
}
/** Whether the next part of an expression is one of the given signs. Called by the readers below. */
const isNext = ({ parts, at }, ...signs) => parts[at]?.kind === 'sign' && signs.includes(parts[at].text);
/** Reads the ways an expression has, separated by `|`. Called by {@link treeOfExpression} and for each group. */
function readChoices(reader) {
  const ways = [readSequence(reader)];
  while (isNext(reader, '|')) {
    reader.at += 1;
    ways.push(readSequence(reader));
  }
  return { kind: 'ways', parts: ways };
}
/** Reads parts that stand one behind the other. Called by {@link readChoices}. */
function readSequence(reader) {
  const parts = [];
  while (reader.at < reader.parts.length && !isNext(reader, '|', ')')) parts.push(readOften(reader));
  return { kind: 'row', parts };
}
/** Reads one part and how often it stands. Called by {@link readSequence}. */
function readOften(reader) {
  const part = readSingle(reader), next = reader.parts[reader.at];
  if (next?.kind !== 'often') return part;
  reader.at += 1;
  const [least, most] = timesOfSign(next.text);
  return { kind: 'repeat', least, most, parts: [part] };
}
/** Reads a sign, a class of signs, an end of the text, or a group. Called by {@link readOften}. */
function readSingle(reader) {
  const { kind, text } = reader.parts[reader.at];
  reader.at += 1;
  if (kind === 'one') return { kind: 'one', text };
  if (kind === 'sign') return { kind: text === '^' ? 'start' : 'end' };
  // A brace that counts nothing stands for itself.
  if (kind === 'often') return refuseUndecided('has a part Codebook does not compare');
  const inside = readChoices(reader);
  reader.at += 1;
  return inside;
}
/** Reads a regular expression as a tree. Called by {@link answerFor}. @example treeOfExpression('a|b').parts.length // => 2 */
const treeOfExpression = source => readChoices({ parts: expressionPartsOf(source), at: 0 });

// ---- The nets ----

/**
 * Makes the list of what a net's steps take: each once, as the signs it takes. Called by {@link sidesOf}.
 * @returns
 * - `placeOf(key, set)`: lists a set under its key, and answers its place. `takes(sign)` tells a sign of one unit; `pairs` tells of those with two. A set that takes no sign of a line cannot be shown by a text of one
 * - `all()`: the sets, each with `taken`, the signs of a line it takes
 */
function createSignSets() {
  const sets = new Map();
  return {
    placeOf(key, set) {
      if (!sets.has(key)) {
        const taken = Uint8Array.from(LINE_SIGNS, sign => set.takes(sign) ? 1 : 0);
        if (!taken.includes(1)) refuseUndecided('needs a sign that no text of one line holds');
        sets.set(key, { ...set, place: sets.size, taken });
      }
      return sets.get(key).place;
    },
    all: () => [...sets.values()],
  };
}
/** What a set of a grammar, or of an expression with the flag u, takes of the signs with two units: whether it takes one (`takes`), and where that changes (`cuts`). Called for the parts that take signs. @example pairsWithin([[0x1f600, 0x1f64f]], false).takes(0x1f600) // => true */
const pairsWithin = (ranges, isNot) => ({ takes: code => ranges.some(([from, to]) => code >= from && code <= to) !== isNot, cuts: ranges.flatMap(([from, to]) => [from, to + 1]).filter(code => code > PAIRED.first && code <= PAIRED.last) });
/** The same for a class of an expression with the flag u, found by running it over all these signs. Called by {@link expressionSetOf}. */
function pairsTakenBy(text, flags) {
  const runs = new RegExp(`(?:${text})+`, `g${flags}`), ranges = [];
  for (let from = PAIRED.first; from <= PAIRED.last; from += 8_192) {
    for (const { index, 0: run } of signsFrom(from, from + 8_191).matchAll(runs)) ranges.push([from + index / 2, from + (index + run.length) / 2 - 1]);
  }
  return pairsWithin(ranges, false);
}
/** What a class or a sign of an expression takes. Without the flag u it reads the two units of a sign one after the other, so it is asked for each. Called for its parts (`one`). */
function expressionSetOf(text, flags) {
  const pattern = new RegExp(text, flags), takes = sign => pattern.test(sign), unitsFrom = first => Uint8Array.from({ length: PAIRED.halves }, (_no, index) => takes(String.fromCharCode(first + index)) ? 1 : 0);
  return { takes, get pairs() { return flags.includes('u') ? pairsTakenBy(text, flags) : { high: unitsFrom(PAIRED.high), low: unitsFrom(PAIRED.low) }; } };
}
/** Makes a net of places. Each has steps that take a sign (`steps`), steps that take none (`free`), and those that are open only at the start or the end of a text. Called by {@link sidesOf}. @throws Undecided, when the places are too many. */
function createNet() {
  const places = [];
  return { places, add: () => {
    if (places.length >= WALK_LIMITS.places) refuseUndecided('is too large to be compared with its tracks');
    return places.push({ steps: [], free: [], start: [], end: [] }) - 1;
  } };
}
/** Adds a part that stands several times to a net. Called by {@link addPart}. A part without an end goes back to its own start. */
function addRepeat({ least, most, parts: [part] }, from, net, tools) {
  let at = from;
  for (let count = 0; count < least; count += 1) at = addPart(part, at, net, tools);
  const isEndless = most >= tools.endless, out = net.add();
  net.places[at].free.push(out);
  if (isEndless) net.places[addPart(part, out, net, tools)].free.push(out);
  for (let count = least; !isEndless && count < most; count += 1) {
    at = addPart(part, at, net, tools);
    net.places[at].free.push(out);
  }
  return out;
}
/** Adds one step that takes a sign. Called for the parts that take signs. */
function addStep(set, from, net) {
  const to = net.add();
  net.places[from].steps.push([set, to]);
  return to;
}
/** What each kind of part adds to a net from a place; each answers the place behind it. */
const ADDED = {
  row: ({ parts }, from, net, tools) => parts.reduce((at, part) => addPart(part, at, net, tools), from),
  ways: ({ parts }, from, net, tools) => {
    const out = net.add();
    for (const part of parts) net.places[addPart(part, from, net, tools)].free.push(out);
    return out;
  },
  repeat: addRepeat,
  start: (_part, from, net) => { const to = net.add(); net.places[from].start.push(to); return to; },
  end: (_part, from, net) => { const to = net.add(); net.places[from].end.push(to); return to; },
  one: ({ text }, from, net, { signs, flags }) => addStep(signs.placeOf(`one ${text}`, expressionSetOf(text, flags)), from, net),
  text: ({ text }, from, net, { signs }) => [...text].reduce((at, sign) => addStep(signs.placeOf(`text ${sign}`, { takes: other => other === sign, pairs: pairsWithin([[sign.codePointAt(0), sign.codePointAt(0)]], false) }), at, net), from),
  set: (part, from, net, { signs, isInSet }) => addStep(signs.placeOf(`set ${part.isNot} ${JSON.stringify(part.ranges)}`, { takes: sign => isInSet(part, sign), pairs: pairsWithin(part.ranges, part.isNot) }), from, net),
  // No sign with two units is a blank.
  visible: (_part, from, net, { signs }) => addStep(signs.placeOf('visible', { takes: sign => /\S/.test(sign), pairs: pairsWithin([], true) }), from, net),
  any: (_part, from, net, { signs }) => addRepeat({ least: 1, most: Infinity, parts: [{ kind: 'visible' }] }, from, net, { signs, endless: Infinity }),
  rule: ({ name }, from, net, tools) => {
    // A grammar that names itself is no regular one, and its net would never end.
    if (tools.open.includes(name)) refuseUndecided('is compared only with a grammar whose rules do not name themselves');
    return addPart(tools.treeOf(name), from, net, { ...tools, open: [...tools.open, name] });
  },
};
/** Adds a part of a tree to a net, from a place on. Called by {@link sidesOf} and for each nested part. @returns The place behind it. */
const addPart = (part, from, net, tools) => ADDED[part.kind](part, from, net, tools);
/** Lists the places reached from some without taking a sign, in order. Called by {@link differenceIn}. @param edges - Which ends of the text stand here: `start`, `end`. */
function reachedFrom(places, from, edges) {
  const reached = new Set(from);
  for (const at of reached) for (const kind of ['free', ...edges]) for (const next of places[at][kind]) reached.add(next);
  return [...reached].toSorted((one, other) => one - other);
}
/**
 * Sorts the signs of a line into kinds that every set takes or leaves as a whole.
 * Called by {@link sidesOf}.
 * @returns For each kind its first sign, and what is asked of the sets for each step it takes: one for the tracks (`tracks`), one for the expression (`expression`).
 */
function kindsOfSigns(sets) {
  const kindOf = new Uint32Array(LINE_SIGNS.length);
  let count = 1;
  for (const { taken } of sets) {
    const renamed = new Map();
    for (let index = 0; index < kindOf.length; index += 1) {
      const pair = kindOf[index] * 2 + taken[index];
      if (!renamed.has(pair)) renamed.set(pair, renamed.size);
      kindOf[index] = renamed.get(pair);
    }
    count = renamed.size;
  }
  return Array.from({ length: count }, (_no, kind) => {
    const first = kindOf.indexOf(kind), takenBy = sets.map(({ taken }) => taken[first] === 1);
    return { sign: LINE_SIGNS[first], tracks: [takenBy], expression: [takenBy] };
  });
}
/** The units of a sign that has two, each by its place among those that stand there. Called by {@link pairedKindOf} and {@link pairedSignsWithin}. @example unitsOf(0x1f600) // => [61, 512] */
const unitsOf = code => [(code - PAIRED.first) >> 10, (code - PAIRED.first) % PAIRED.halves];
/** What the sets take of one sign with two units: the tracks and an expression with the flag u take it in one step, any other expression in two. Called by {@link pairedKindsOf}. */
function pairedKindOf(code, sets) {
  const [high, low] = unitsOf(code), whole = sets.map(({ pairs }) => pairs.takes?.(code) === true);
  const halves = ['high', 'low'].map((half, index) => sets.map(({ pairs }) => pairs[half]?.[index ? low : high] === 1));
  return { sign: String.fromCodePoint(code), tracks: [whole], expression: sets.some(({ pairs }) => pairs.high) ? halves : [whole] };
}
/** The first places of a list whose units the sets take alike. Called by {@link pairedSignsWithin}. @example firstsOf('low', sets, 0, 1023).length // => 2 */
function firstsOf(half, sets, from, to) {
  const met = new Map();
  for (let place = from; place <= to; place += 1) {
    const key = sets.map(({ pairs }) => pairs[half]?.[place] ?? 0).join('');
    if (!met.has(key)) met.set(key, place);
  }
  return [...met.values()];
}
/** Signs with two units from one to another that stand for all of them, where no set of whole signs changes between: one for each way the sets take their units. Called by {@link pairedKindsOf}. */
function pairedSignsWithin(from, to, sets) {
  if (!sets.some(({ pairs }) => pairs.high)) return [from];
  const [[first, start], [last, end]] = [unitsOf(from), unitsOf(to)];
  // The first and the last of the first units may stand before a part of the second ones alone.
  const highs = [...new Set([first, last, ...last - first > 1 ? firstsOf('high', sets, first + 1, last - 1) : []])];
  return highs.flatMap(high => firstsOf('low', sets, high === first ? start : 0, high === last ? end : PAIRED.halves - 1).map(low => PAIRED.first + high * PAIRED.halves + low));
}
/**
 * Sorts the signs with two units into kinds, as {@link kindsOfSigns} does those with one.
 * An expression without the flag u meets two units where the reader and the tracks see one sign, so `.` takes only half of 😀.
 * Called by {@link sidesOf}.
 */
function pairedKindsOf(given) {
  const sets = given.map(({ pairs }) => ({ pairs })), kinds = new Map(), cuts = new Set([PAIRED.first, ...sets.flatMap(({ pairs }) => pairs.cuts ?? []), PAIRED.last + 1]);
  const ordered = [...cuts].toSorted((one, other) => one - other);
  const add = code => { const kind = pairedKindOf(code, sets), key = JSON.stringify([kind.tracks, kind.expression]); if (!kinds.has(key)) kinds.set(key, kind); };
  add(SEEN_PAIR);
  ordered.slice(1).forEach((end, index) => pairedSignsWithin(ordered[index], end - 1, sets).forEach(add));
  return [...kinds.values()];
}
/** The places behind some once a sign is taken, in one step or in two. Called by {@link differenceIn} and {@link isTakenBy}. */
const placesBehind = (places, from, steps) => steps.reduce((at, takenBy) => reachedFrom(places, at.flatMap(one => places[one].steps.flatMap(([set, to]) => takenBy[set] ? [to] : [])), []), from);
/** Whether a text ends behind a net once its last sign is taken. Called by {@link differenceIn} and {@link isTakenBy}. */
const isAtEnd = ({ net: { places }, out }, at, isEmpty) => reachedFrom(places, at, isEmpty ? ['start', 'end'] : ['end']).includes(out);
/** Walks through two nets at once, the shortest texts first. Called by {@link comparedIn}. @param kinds - The kinds of signs to go on with. @returns The shortest text only one of them takes, or undefined when both take the same. */
function differenceIn({ tracks, expression }, kinds) {
  const { places } = tracks.net, met = new Set();
  const waiting = [{ text: '', one: reachedFrom(places, [tracks.from], ['start']), other: reachedFrom(places, [expression.from], ['start']) }];
  let steps = 0;
  // The list grows while it is read.
  for (const { text, one, other } of waiting) {
    const isTakenByTracks = isAtEnd(tracks, one, text === '');
    if (isTakenByTracks !== isAtEnd(expression, other, text === '')) return { text, isTakenByTracks };
    for (const kind of kinds) {
      const next = { text: text + kind.sign, one: placesBehind(places, one, kind.tracks), other: placesBehind(places, other, kind.expression) }, key = `${next.one}|${next.other}`;
      steps += one.length + other.length;
      if (met.has(key)) continue;
      if (met.size >= WALK_LIMITS.pairs || steps > WALK_LIMITS.steps) refuseUndecided('is too large to be compared with its tracks');
      met.add(key);
      waiting.push(next);
    }
  }
  return undefined;
}
/** Any signs, before or behind an expression that is not bound to the ends of the text. */
const ANY_SIGNS = { kind: 'repeat', least: 0, most: Infinity, parts: [{ kind: 'one', text: '[^]' }] };
/** Makes the nets of the tracks and of an expression in one of its two meanings, with the kinds of signs they tell apart. Called by {@link comparedIn}. @param tree - The expression's tree with what may stand around it. */
function sidesOf({ tree: ownTree, treeOf, name, isInSet, endless }, tree, flags) {
  const signs = createSignSets(), net = createNet();
  const sideOf = (part, tools) => { const from = net.add(); return { net, from, out: addPart(part, from, net, tools) }; };
  const tracks = sideOf(ownTree, { signs, isInSet, treeOf, endless, open: [name] }), expression = sideOf(tree, { signs, endless: Infinity, flags: flags.replace(/[^iu]/g, '') });
  return { tracks, expression, sets: signs.all(), isByUnit: !flags.includes('u') };
}
/** Whether an expression takes a text, by its net and never by running it: the source's expression could need years for it. Called through {@link comparedWith}. */
function isTakenBy({ expression, sets, isByUnit }, text) {
  const { places } = expression.net, signs = isByUnit ? text.split('') : [...text];
  const start = reachedFrom(places, [expression.from], ['start']);
  return isAtEnd(expression, signs.reduce((at, sign) => placesBehind(places, at, [sets.map(({ takes }) => takes(sign))]), start), text === '');
}
/** Compares the tracks with an expression in one of its meanings: by the signs with one unit, and where these show no difference, by all. Called by {@link answerFor}. @returns `found`, the difference; or `isPaired` for one that an expression makes only because it reads a sign as two units. */
function comparedIn(rule, tree, flags) {
  const sides = sidesOf(rule, tree, flags), kinds = kindsOfSigns(sides.sets), found = differenceIn(sides, kinds);
  const paired = found ? undefined : differenceIn(sides, [...kinds, ...pairedKindsOf(sides.sets)]);
  return { sides, found: found ?? (sides.isByUnit ? undefined : paired), isPaired: sides.isByUnit && paired !== undefined };
}
/** Whether tracks and an expression take the same texts in one of its meanings. Called by {@link answerFor}. */
const isAlike = ({ found, isPaired }) => !found && !isPaired;
/** Compares the tracks with both meanings of an expression. Called by {@link comparedWith}, which describes the answer. */
function answerFor(rule, { source, flags }) {
  const tree = treeOfExpression(source), row = parts => ({ kind: 'row', parts });
  const whole = comparedIn(rule, row([{ kind: 'start' }, tree, { kind: 'end' }]), flags);
  if (isAlike(whole)) return { isSame: true };
  const free = comparedIn(rule, row([flags.includes('y') ? { kind: 'start' } : ANY_SIGNS, tree, ANY_SIGNS]), flags);
  if (isAlike(free)) return { isSame: true };
  const paired = [whole, free].find(({ isPaired }) => isPaired);
  if (paired) return { undecided: 'counts a sign such as “😀” as two, and the tracks count it as one', takes: text => isTakenBy(paired.sides, text) };
  // `^a|b$` is bound only way by way, so what it is found in tells more than what it takes whole.
  return { difference: tree.parts.length > 1 ? free.found : whole.found };
}
/**
 * Compares the tracks of a rule with a regular expression, over every text of one line.
 *
 * An expression that is not bound to both ends of the text has two meanings: which texts it is found in, and which texts it takes whole. Tracks that show either are right.
 * Called by `explainer-reading.mjs`.
 * @param rule - `tree` of the rule, its `name`, `treeOf(name)` for the rules it names, and of the grammar `isInSet(part, sign)` and the number that stands for “any number of times” (`endless`).
 * @param expression - `source` and `flags`.
 * @returns
 * - `isSame`: both take the same texts
 * - `difference`: the shortest text (`text`) that one of them takes, and whether it is the tracks (`isTakenByTracks`)
 * - `undecided`: the words for why nobody can say here, with “it” for the expression; with `takes(text)` where only signs such as 😀 tell the two apart
 * @example comparedWith(ruleOf("[a-z]+"), { source: '^[a-z]*$', flags: '' }) // => { difference: { text: '', isTakenByTracks: false } }
 */
export function comparedWith(rule, { source, flags }) {
  try {
    if (flags.includes('v')) refuseUndecided('is written with the flag v, which Codebook does not compare');
    return answerFor(rule, { source, flags });
  } catch (error) {
    if (error.isUndecided) return { undecided: error.message };
    // An expression the engine refuses is none this figure can show either.
    if (error instanceof SyntaxError) return { undecided: 'is no regular expression of JavaScript' };
    throw error;
  }
}
