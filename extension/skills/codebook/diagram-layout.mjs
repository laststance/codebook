/** The text of a drawing: its size in pixels, that of the reader's small text, and how far two lines stand apart. */
export const TEXT = { size: 13, line: 17 };
/** How wide letters are in parts of the text size, a little more than in the fonts the three systems draw the reader with, because nothing measures a text before the page is open. The first kind that fits a letter counts; any other letter takes `OTHER_LETTER`. Read by {@link widthOf}. */
const LETTERS = [
  [/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\u3000-\u303f\u30fb\u30fc\uff01-\uff60\uffe0-\uffe6]/u, 1.02],
  [/\p{Extended_Pictographic}/u, 1.4], [/\p{Mark}/u, 0], [/[iljI.,:;'|]/, .34], [/[ftr()[\]/\\! -]/, .42], [/[mwMW@%—…]/, 1], [/[#+<>=~^→]/, .84], [/[DGHNOQU&]/, .78], [/\p{Lu}/u, .7],
];
const OTHER_LETTER = .64;
/** The widest a word may be before it breaks inside, in pixels: twenty letters, more than nearly every word of a language has. Read by {@link linesOf}. */
const WORD_ROOM = 174;
/** Scripts that write their words without spaces between them. Read by {@link piecesOf}. */
const UNSPACED = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;
const WORDS = new Intl.Segmenter('ja', { granularity: 'word' });
/** What never begins a line (a closing mark, a small or a lengthening sign), what begins one only after a mark (the endings and particles of Japanese), and what never ends one. Read by {@link joinedWords}. */
const NEVER_FIRST = /^[ー々ゝ、。，．・：；！？!?,.;:)\]}」』】〉》〕）］｝%％…‥ぁぃぅぇぉっゃゅょァィゥェォッャュョ]/u, ENDING = /^\p{Script=Hiragana}/u, AFTER_MARK = /[、。，．・：；！？!?,.;:…‥]$/u, NEVER_LAST = /[「『【〈《〔（［｛([{]$/u;
/** Where a long identifier, a path or a call may break, the better place first: behind a sign that joins its parts, before a capital letter, and between any two letters. Read by {@link cutText}. */
const WORD_BREAKS = [/(?<=[-/._@:,(=&?])(?![-/._@:,(=&?])/u, /(?<=[\p{Ll}\d])(?=\p{Lu})|(?<=\p{Lu})(?=\p{Lu}\p{Ll})/u, /(?=.)/su];

/** How wide a text is drawn, in pixels ({@link LETTERS}). @example widthOf('id') // => 12 */
const widthOf = text => Math.ceil([...text].reduce((sum, letter) => sum + (LETTERS.find(([kind]) => kind.test(letter))?.[1] ?? OTHER_LETTER), 0) * TEXT.size);
/** Joins the words of a script without spaces so that a line may break between any two of them. Called by {@link piecesOf}. @example joinedWords(['倉庫', 'に', 'ある', '数']) // => ['倉庫にある', '数'] */
const joinedWords = words => words.reduce((pieces, word) => {
  const last = pieces.at(-1);
  if (last !== undefined && (NEVER_LAST.test(last) || NEVER_FIRST.test(word) || (ENDING.test(word) && !AFTER_MARK.test(last)))) pieces[pieces.length - 1] += word;
  else pieces.push(word);
  return pieces;
}, []);
/** The parts of a text between which its language lets a line break: at a space, and between the words of a script without spaces. Called by {@link linesOf}. @example piecesOf('read 倉庫にある数') // => [{ text: 'read', isAfterSpace: false }, { text: '倉庫にある', isAfterSpace: true }, { text: '数', isAfterSpace: false }] */
const piecesOf = text => text.replace(/\s+/g, ' ').trim().split(' ').flatMap((word, index) =>
  (UNSPACED.test(word) ? joinedWords([...WORDS.segment(word)].map(({ segment }) => segment)) : [word]).map((piece, place) => ({ text: piece, isAfterSpace: index > 0 && place === 0 })));
/** Cuts a word that is wider than its room, at the next kind of {@link WORD_BREAKS} only where a part alone is still too wide. Called by {@link linesOf}. @example cutText('std::HashMap', 60) // => ['std::', 'Hash', 'Map'] */
const cutText = (text, room, [here, ...further] = WORD_BREAKS) => widthOf(text) <= room || here === undefined ? [text] : text.split(here).flatMap(part => cutText(part, room, further));
/** Puts pieces into lines as wide as the room allows. A space at which a line breaks stays at its end, so that the lines read one after the other are still the text. Called by {@link linesOf}. */
const filledLines = (pieces, room) => pieces.reduce((lines, { text, isAfterSpace }) => {
  const longer = `${lines.at(-1) ?? ''}${isAfterSpace ? ' ' : ''}${text}`;
  if (lines.length && widthOf(longer) > room) { if (isAfterSpace) lines[lines.length - 1] += ' '; lines.push(text); } else lines[Math.max(0, lines.length - 1)] = longer;
  return lines;
}, []);
/**
 * Breaks a text into lines where its language allows it, all about as long as each other.
 * Called for the text of every node and every label.
 * @param text - The text.
 * @param room - The width a line may have; a longer word widens it up to {@link WORD_ROOM}.
 * @returns The lines; none is wider than the room.
 * @example linesOf('the merged configuration', 100) // => ['the merged ', 'configuration']
 */
function linesOf(text, room) {
  const whole = piecesOf(text), parts = whole.flatMap(piece => cutText(piece.text, room, WORD_BREAKS.slice(0, -1)));
  const own = Math.max(room, Math.min(WORD_ROOM, Math.max(...parts.map(widthOf)))), pieces = whole.flatMap(({ text: word, isAfterSpace }) => cutText(word, own).map((part, index) => ({ text: part, isAfterSpace: isAfterSpace && index === 0 })));
  let lines = filledLines(pieces, own);
  // Narrower as long as no further line is needed: no last line of one short word.
  for (let width = own - 6; width > 0; width -= 6) {
    const narrower = filledLines(pieces, width);
    if (narrower.length > lines.length || narrower.some(line => widthOf(line.trimEnd()) > width)) break;
    lines = narrower;
  }
  return lines;
}

/**
 * Distances of a flow in pixels.
 * - `padX`, `padY`: from the edge of a box to its text; `edge`: from the edge of the drawing to what it holds, so that no line is cut
 * - `parts`, `labels`, `lines`: between two boxes, between a label and what stands beside it, between two lines side by side
 * - `stub`: how far an arrow runs straight before it turns and before it arrives, enough for its head; `straight`: the room between two layers where nothing turns; `track`: between two lines that turn there
 * - `port`: how far from the middle of a box an arrow leaves where another one arrives, so that they do not read as one arrow with two heads
 * - `bend`: the radius of a turn; `loop`: how far an arrow of a box to itself reaches out
 */
const FLOW = { padX: 10, padY: 8, edge: 3, parts: 28, labels: 16, lines: 14, stub: 14, straight: 20, track: 10, port: 9, bend: 6, loop: 26 };
/** What it costs that a line would lie on top of another one: more than any crossings, so this is left only where no other order avoids it. Read by {@link costOfOrder}. */
const COVERED_LINE = 100;
/** How often {@link orderedLayers} goes through a flow, each time once down or once up. A flow of 24 nodes has its order after a few times; the rest are for a dense one. */
const ORDER_ROUNDS = 16;

/** The sum of what a function gives for each entry. @example sumOf([1, 2], value => value * 2) // => 6 */
const sumOf = (entries, amountOf) => entries.reduce((sum, entry, index) => sum + amountOf(entry, index), 0);

/** Joins two points of a net by a way with room in both directions; each way knows the one back, `reverse`. Called by {@link growingTogether}. @param ways - The ways that leave each point. */
function joinPoints(ways, from, to, room, roomBack) {
  const there = { to, room }, back = { to: from, room: roomBack, reverse: there };
  there.reverse = back;
  ways[from].push(there);
  ways[to].push(back);
}
/** How each point is reached first from a source over ways that have room left. Called by {@link growingTogether}. @returns The way that leads to each point reached; none leads to the source. */
function reachedFrom(source, ways) {
  const cameBy = new Map([[source, undefined]]);
  // What is added on the way is visited too.
  for (const at of cameBy.keys()) for (const way of ways[at].filter(({ to, room }) => room > 0 && !cameBy.has(to))) cameBy.set(way.to, way);
  return cameBy;
}
/**
 * Finds the values that together save the most when they grow by the same amount: the smallest cut between those that gain by it and those that lose.
 * Called by {@link settled} for each of its steps.
 * @param gains - What each value saves when it alone grows.
 * @param ties - Pairs that agree now, `{ from, to, weight }`: it costs the weight when only one of them grows.
 * @param pushes - Pairs without room between them, `{ before, after }`: the first takes the second along.
 * @returns The places of those values in the list; none when nothing is saved.
 */
function growingTogether(gains, ties, pushes) {
  const source = gains.length, sink = source + 1, ways = Array.from({ length: source + 2 }, () => []);
  gains.forEach((gain, place) => {
    if (gain > 0) joinPoints(ways, source, place, gain, 0);
    if (gain < 0) joinPoints(ways, place, sink, -gain, 0);
  });
  for (const { from, to, weight } of ties) joinPoints(ways, from, to, weight, weight);
  for (const { before, after } of pushes) joinPoints(ways, before, after, Infinity, 0);
  // Fills one way from the source to the sink after the other; what the source still reaches when none is left is the answer.
  for (;;) {
    const cameBy = reachedFrom(source, ways), taken = [];
    if (!cameBy.has(sink)) return new Set([...cameBy.keys()].filter(place => place !== source));
    for (let way = cameBy.get(sink); way; way = cameBy.get(way.reverse.to)) taken.push(way);
    const least = Math.min(...taken.map(({ room }) => room));
    for (const way of taken) { way.room -= least; way.reverse.room += least; }
  }
}
/** How much longer a link is than it wants to be; negative when it is shorter. Called by {@link settled} and {@link centred}. @example missOf([10, 40], { from: 0, to: 1, length: 20 }) // => 10 */
const missOf = (values, { from, to, length }) => values[to] - values[from] - length;
/** The room a gap has left. Called by {@link settled} and {@link centred}. @example slackOf([10, 40], { before: 0, after: 1, room: 20 }) // => 10 */
const slackOf = (values, { before, after, room }) => values[after] - values[before] - room;
/**
 * Moves values along a line until every link is as near to its length as the gaps allow: the sum of what the links miss, times their weights, is the least there is.
 * Why: one rule gives both the rows of a flow (short arrows) and the places in a row (straight arrows), for any flow.
 * Called by {@link rowsOf} and {@link placesAcross}.
 * @param start - Whole numbers that keep every gap.
 * @param links - `{ from, to, length, weight }`: `to` wants to stand `length` behind `from`.
 * @param gaps - `{ before, after, room }`: `after` stands at least `room` behind `before`.
 * @returns The values; of equally good ones those nearest to the start.
 * @example settled([0, 1, 5], [{ from: 0, to: 2, length: 0, weight: 1 }], [{ before: 0, after: 1, room: 1 }, { before: 1, after: 2, room: 1 }]) // => [3, 4, 5]
 */
function settled(start, links, gaps) {
  const values = [...start];
  for (;;) {
    const gains = values.map(() => 0);
    for (const link of links) {
      const gain = Math.sign(missOf(values, link)) * link.weight;
      gains[link.from] += gain;
      gains[link.to] -= gain;
    }
    const growing = growingTogether(gains, links.filter(link => missOf(values, link) === 0), gaps.filter(gap => slackOf(values, gap) === 0));
    if (growing.size === 0) return values;
    // As far as the first link that has its length then, or the first gap that has no room left.
    const misses = links.filter(({ from, to }) => growing.has(from) !== growing.has(to)).map(link => growing.has(link.from) ? missOf(values, link) : -missOf(values, link));
    const slacks = gaps.filter(({ before, after }) => growing.has(before) && !growing.has(after)).map(gap => slackOf(values, gap));
    const step = Math.min(...misses.filter(miss => miss > 0), ...slacks);
    for (const place of growing) values[place] += step;
  }
}
/** Puts what may stand at several places for the same cost into their middle: a node between the two it leads to, with everything that runs straight into it. Called by {@link placesAcross} after {@link settled}, with the same links and gaps. */
function centred(start, links, gaps) {
  const values = [...start], groupOf = values.map((_value, place) => place);
  const rootOf = place => groupOf[place] === place ? place : rootOf(groupOf[place]);
  for (const link of links) if (missOf(values, link) === 0) groupOf[rootOf(link.from)] = rootOf(link.to);
  for (const root of new Set(values.map((_value, place) => rootOf(place)))) {
    const isIn = place => rootOf(place) === root;
    const pulls = links.filter(({ from, to }) => isIn(from) !== isIn(to)).map(link => ({ weight: link.weight, miss: isIn(link.from) ? missOf(values, link) : -missOf(values, link) }));
    // Only a group that is pulled as much to one side as to the other moves for nothing.
    const isFree = pulls.length > 0 && pulls.every(({ miss }) => miss !== 0) && sumOf(pulls, ({ miss, weight }) => Math.sign(miss) * weight) === 0;
    if (!isFree) continue;
    const after = Math.min(...pulls.map(({ miss }) => miss).filter(miss => miss > 0), ...gaps.filter(gap => isIn(gap.before) && !isIn(gap.after)).map(gap => slackOf(values, gap)));
    const before = Math.min(...pulls.map(({ miss }) => -miss).filter(miss => miss > 0), ...gaps.filter(gap => isIn(gap.after) && !isIn(gap.before)).map(gap => slackOf(values, gap)));
    values.forEach((_value, place) => { if (isIn(place)) values[place] += Math.trunc((after - before) / 2); });
  }
  return values;
}

/** The ids of the nodes in the order a record's own rows and columns are read; a node without them stands after those with them, in the order of the record. Called by {@link flowDrawnIn}. @example readingOrderOf([{ id: 'b', row: 1 }, { id: 'a', row: 0 }, { id: 'c' }]) // => ['a', 'b', 'c'] */
const readingOrderOf = nodes => {
  const before = (first, second) => first === second ? 0 : first < second ? -1 : 1;
  return [...nodes].sort((first, second) => before(first.row ?? Infinity, second.row ?? Infinity) || before(first.column ?? Infinity, second.column ?? Infinity)).map(({ id }) => id);
};
/** The arrows that lead back to a node the flow has come from; the others lead from its starts to its ends. Called by {@link flowDrawnIn}. @param order - The ids in the order in which the flow is followed. */
function arrowsBackOf(order, edges) {
  const back = new Set(), open = new Set(), done = new Set();
  const follow = id => {
    open.add(id);
    for (const edge of edges.filter(({ from }) => from === id).sort((first, second) => order.indexOf(first.to) - order.indexOf(second.to))) {
      if (open.has(edge.to)) back.add(edge);
      else if (!done.has(edge.to)) follow(edge.to);
    }
    open.delete(id);
    done.add(id);
  };
  // First from the nodes nothing leads to; a flow that only goes round begins at the node that is read first.
  const starts = order.filter(id => edges.every(({ to }) => to !== id));
  for (const id of [...starts, ...order]) if (!done.has(id)) follow(id);
  return back;
}
/** The smallest rows that keep every gap. Called by {@link rowsOf}. */
function earliestRowsOf(count, gaps) {
  const rows = Array.from({ length: count }, () => 0);
  // A row is at most as deep as there are nodes; each round moves a node below the ones before it.
  for (let round = 0; round < count; round += 1) for (const { before, after, room } of gaps) rows[after] = Math.max(rows[after], rows[before] + room);
  return rows;
}
/**
 * The row of each node: below every node that leads to it, near to its neighbours, and with at most `perRow` in one row.
 * Called by {@link flowDrawnIn}.
 * @param order - The ids in reading order.
 * @param spans - Each arrow with the ids of its `upper` and its `lower` node.
 * @returns The rows by id, the first one 0.
 */
function rowsOf(order, spans, perRow) {
  const links = spans.map(({ upper, lower }) => ({ from: order.indexOf(upper), to: order.indexOf(lower), length: 0, weight: 1 }));
  const gaps = links.map(({ from, to }) => ({ before: from, after: to, room: 1 }));
  for (;;) {
    const rows = settled(earliestRowsOf(order.length, gaps), links, gaps), first = Math.min(...rows);
    const crowded = order.map((_id, row) => order.map((_other, place) => place).filter(place => rows[place] === first + row)).find(row => row.length > perRow);
    if (!crowded) return new Map(order.map((id, place) => [id, rows[place] - first]));
    // What has no place in a row stands below the node that took it.
    crowded.slice(perRow).forEach((after, index) => gaps.push({ before: crowded[index], after, room: 1 }));
  }
}

/** The middle one of some places; not a number without any. Called by {@link orderedLayers}. @example middleOf([4, 1, 2]) // => 2 */
const middleOf = places => {
  const sorted = [...places].sort((first, second) => first - second), half = sorted.length >> 1;
  return sorted.length % 2 ? sorted[half] : (sorted[half - 1] + sorted[half]) / 2;
};
/** How often the lines of two cells cross on their way to another layer when the first cell stands before the second. Called by {@link orderedLayers}. @param first - Where the lines of the first cell end there. @example crossingsBetween([0, 2], [1]) // => 1 */
const crossingsBetween = (first, second) => sumOf(first, own => second.filter(other => own > other).length);
/**
 * Orders the cells of each layer so that few lines cross.
 * Called by {@link flowDrawnIn}.
 * @param layers - The cells of each layer in the order the flow is followed; it stays where another order saves no crossing.
 * @param joints - The pairs of cells in neighbouring layers that a line joins, the upper one first.
 * @returns The layers in their new order.
 */
function orderedLayers(layers, joints) {
  const above = new Map(layers.flat().map(cell => [cell, []])), below = new Map(layers.flat().map(cell => [cell, []]));
  for (const [upper, lower] of joints) { above.get(lower).push(upper); below.get(upper).push(lower); }
  const current = layers.map(layer => [...layer]);
  const endsOf = (cell, neighbours, layer) => neighbours.get(cell).map(other => layer.indexOf(other));
  const crossingsAbove = index => {
    const ends = current[index].map(cell => endsOf(cell, above, current[index - 1]));
    return sumOf(ends, (own, place) => sumOf(ends.slice(place + 1), other => crossingsBetween(own, other)));
  };
  const crossings = () => sumOf(current.slice(1), (_layer, index) => crossingsAbove(index + 1));
  const sortLayer = (index, neighbours, from) => {
    const middles = new Map(current[index].map(cell => [cell, middleOf(endsOf(cell, neighbours, current[from]))])), isLoose = cell => Number.isNaN(middles.get(cell));
    const sorted = current[index].filter(cell => !isLoose(cell)).sort((first, second) => middles.get(first) - middles.get(second));
    // A cell without a neighbour there keeps its place; the others share the places left.
    current[index] = current[index].map(cell => isLoose(cell) ? cell : sorted.shift());
  };
  const swapNeighbours = (layer, index) => {
    const sides = [[above, current[index - 1]], [below, current[index + 1]]].filter(([, other]) => other);
    const costOf = (first, second) => sumOf(sides, ([neighbours, other]) => crossingsBetween(endsOf(first, neighbours, other), endsOf(second, neighbours, other)));
    for (let place = 1; place < layer.length; place += 1) {
      const [first, second] = [layer[place - 1], layer[place]];
      if (costOf(second, first) < costOf(first, second)) layer.splice(place - 1, 2, second, first);
    }
  };
  let best = layers, fewest = crossings();
  for (let round = 0; round < ORDER_ROUNDS && fewest > 0; round += 1) {
    // Down and up in turn: each layer after the one it was just sorted by.
    if (round % 2 === 0) for (let index = 1; index < current.length; index += 1) sortLayer(index, above, index - 1);
    else for (let index = current.length - 2; index >= 0; index -= 1) sortLayer(index, below, index + 1);
    current.forEach(swapNeighbours);
    const count = crossings();
    if (count < fewest) { fewest = count; best = current.map(layer => [...layer]); }
  }
  return best;
}

/** A block of text lines with its size; both numbers are even, so that its middle is a whole pixel. Called for every box and label. @example blockOf(['id', 'text']) // => { lines: ['id', 'text'], width: 28, height: 34 } */
const blockOf = lines => ({ lines, width: 2 * Math.ceil(Math.max(...lines.map(line => widthOf(line.trimEnd()))) / 2), height: lines.length * TEXT.line + lines.length % 2 });
/** The label of an arrow: its condition in square brackets, then what happens. Brackets mark a condition in every language. Called for the arrows of a flow and of a sequence. @example labelBlockOf({ label: 'throws', condition: 'no note' }, 150).lines // => ['[no note]', 'throws'] */
const labelBlockOf = ({ label, condition }, room) => blockOf([...condition ? linesOf(`[${condition}]`, room) : [], ...linesOf(label, room)]);
/** A label around its middle, with the box behind it that interrupts its own arrow. Called for the arrows of a flow and of a sequence. @example labelAt(blockOf(['id']), 100, 50) // => { lines: ['id'], box: { x: 92, y: 41, width: 16, height: 18 } } */
const labelAt = ({ lines, width, height }, x, y) => ({ lines, box: { x: x - width / 2 - 2, y: y - height / 2, width: width + 4, height } });
/** A line through points that turns with a small radius. Called for the arrows of a flow and of a sequence. @example roundedPath([[0, 0], [0, 20], [30, 20]]) // => 'M0 0 L0 14 Q0 20 6 20 L30 20' */
function roundedPath(points) {
  const turns = points.slice(1, -1).map((turn, index) => {
    const sides = [points[index], points[index + 2]], lengthTo = other => Math.abs(other[0] - turn[0]) + Math.abs(other[1] - turn[1]);
    const radius = Math.min(FLOW.bend, ...sides.map(other => lengthTo(other) / 2));
    const [start, end] = sides.map(other => turn.map((value, axis) => value + Math.sign(other[axis] - value) * radius).join(' '));
    return `L${start} Q${turn.join(' ')} ${end}`;
  });
  return [`M${points[0].join(' ')}`, ...turns, `L${points.at(-1).join(' ')}`].join(' ');
}

/** What one cell of a layer keeps free towards the next one. Called by {@link placesAcross}. @example distanceBetween({ kind: 'part' }, { kind: 'line' }) // => 16 */
const distanceBetween = (first, second) => {
  if (first.kind !== second.kind) return FLOW.labels;
  return { part: FLOW.parts, label: FLOW.labels, line: FLOW.lines }[first.kind];
};
/** The cell of a node: its box, and at the right of it the labels of the arrows it has to itself. `before` and `after` are its reach from the middle of the box across the flow, `depth` its size along the flow. Called by {@link flowDrawnIn}. */
function partCellOf(node, edges, { isSideways, nodeRoom, labelRoom }) {
  const text = blockOf(linesOf(node.label, nodeRoom)), labels = edges.filter(({ from, to }) => from === node.id && to === node.id).map(edge => ({ edge, ...labelBlockOf(edge, labelRoom) }));
  const width = text.width + FLOW.padX * 2, height = Math.max(text.height + FLOW.padY * 2, sumOf(labels, label => label.height + FLOW.padY));
  const loopReach = labels.length ? FLOW.loop + FLOW.padX + Math.max(...labels.map(label => label.width)) : 0;
  const [breadth, depth] = isSideways ? [height, width] : [width, height];
  return { kind: 'part', id: node.id, lines: text.lines, width, height, labels, before: breadth / 2, after: breadth / 2 + loopReach, depth };
}
/** The cells of an arrow between its two nodes, one in each layer it passes: one holds its label, beside the node it leaves or, with `isLabelFar`, beside the one it reaches; the others hold its line. Called by {@link flowDrawnIn}. */
function laneOf({ edge, isUp, upper, lower }, rows, { isSideways, isLabelFar = false, labelRoom }) {
  const first = rows.get(upper) * 2 + 1, last = rows.get(lower) * 2 - 1, labelLayer = isUp === isLabelFar ? first : last;
  const text = labelBlockOf(edge, labelRoom), [breadth, depth] = isSideways ? [text.height, text.width] : [text.width, text.height];
  return Array.from({ length: last - first + 1 }, (_unused, index) => first + index === labelLayer
    ? { kind: 'label', layer: labelLayer, ...text, before: breadth / 2 + 2, after: breadth / 2 + 2, depth: isSideways ? depth + 4 : depth }
    : { kind: 'line', layer: first + index, before: 0, after: 0, depth: 0 });
}
/**
 * How far from the middle of a node's side its arrows touch it: in the middle, but apart where some lead down and others up there, those on the left whose neighbours stand there.
 * Called by {@link flowDrawnIn} once the layers have their order.
 * @returns A function that answers this for an arrow's span and one of its ends, `upper` or `lower`.
 */
function portsOf(routes, layers) {
  const placeOf = new Map(layers.flatMap(layer => layer.map((cell, place) => [cell, place])));
  const neighboursOf = (id, end, isUp) => routes.filter(({ span }) => span[end] === id && span.isUp === isUp).map(({ cells }) => placeOf.get(end === 'upper' ? cells[1] : cells.at(-2)));
  const meanOf = places => sumOf(places, place => place) / places.length;
  return (span, end) => {
    const own = neighboursOf(span[end], end, span.isUp), others = neighboursOf(span[end], end, !span.isUp);
    if (!others.length) return 0;
    const isLeft = meanOf(own) === meanOf(others) ? !span.isUp : meanOf(own) < meanOf(others);
    return isLeft ? -FLOW.port : FLOW.port;
  };
}
/**
 * Where each cell stands across the flow: straight below what it follows wherever that is possible, and inside `room`.
 * Called by {@link flowDrawnIn}.
 * @param room - How far apart the two sides of the drawing may stand; what cannot stand closer goes beyond it.
 * @returns The middle of each cell.
 */
function placesAcross(layers, routes, portOf, room) {
  const cells = layers.flat(), numberOf = new Map(cells.map((cell, index) => [cell, index])), left = cells.length, right = left + 1;
  const roomBetween = (first, second) => first.after + distanceBetween(first, second) + second.before;
  // An arrow that is alone at the side of its node runs straight into it; one of several turns there anyway.
  const isAlone = (span, end) => routes.filter(route => route.span[end] === span[end]).length === 1;
  const links = routes.flatMap(({ span, cells: own }) => own.slice(1).map((cell, index) => {
    const isFirst = index === 0, isLast = index === own.length - 2, isBending = (isFirst && !isAlone(span, 'upper')) || (isLast && !isAlone(span, 'lower'));
    return { from: numberOf.get(own[index]), to: numberOf.get(cell), length: (isFirst ? portOf(span, 'upper') : 0) - (isLast ? portOf(span, 'lower') : 0), weight: isBending ? 1 : 8 };
  }));
  const gaps = [
    ...layers.flatMap(layer => layer.slice(1).map((cell, index) => ({ before: numberOf.get(layer[index]), after: numberOf.get(cell), room: roomBetween(layer[index], cell) }))),
    ...cells.flatMap((cell, index) => [{ before: left, after: index, room: cell.before }, { before: index, after: right, room: cell.after }]),
  ];
  // Every layer begins packed around one middle.
  const starts = layers.flatMap(layer => {
    const middles = layer.map((_cell, place) => sumOf(layer.slice(1, place + 1), (cell, index) => roomBetween(layer[index], cell)));
    return middles.map(middle => middle - Math.round((middles[0] + middles.at(-1)) / 2));
  });
  const leftmost = Math.min(...cells.map((cell, index) => starts[index] - cell.before)), rightmost = Math.max(...cells.map((cell, index) => starts[index] + cell.after));
  // The two sides are values like the cells: no arrow is worth as much as keeping them inside the room.
  links.push({ from: left, to: right, length: room, weight: 1000 });
  const values = [settled, centred, centred].reduce((current, better) => better(current, links, gaps), [...starts, leftmost, Math.max(rightmost, leftmost + room)]);
  return new Map(cells.map((cell, index) => [cell, values[index]]));
}

/** Whether a place lies between the two ends of a turn. Called by {@link costOfOrder} and {@link turnsOf}. */
const isWithin = (place, { least, most }) => place > least && place < most;
/** What it costs that one bundle of lines turns nearer to the upper layer than another: the times the two cross, and {@link COVERED_LINE} where one would lie on top of the other. Called by {@link turnsOf}. */
const costOfOrder = (first, second) => first.below.filter(place => isWithin(place, second)).length + second.above.filter(place => isWithin(place, first)).length
  + (first.below.some(place => second.above.some(other => Math.abs(place - other) < FLOW.bend)) ? COVERED_LINE : 0);
/**
 * Gives every bundle of lines that shifts sideways between two layers a track to turn on, so that no two lie on top of each other and few cross.
 * Called by {@link drawnFlow} for each room between two layers.
 * @param bundles - The lines there, those of one node together: `above` and `below` are the places where they leave the upper and reach the lower layer.
 * @returns `trackOf`: the track of each bundle that turns by its `key`, counted from the upper layer; `count`: how many tracks there are; `crossings`: how often lines cross there; `bends`: how many bundles turn, one that is on its way past other nodes counted three times.
 */
function turnsOf(bundles) {
  const spread = bundles.map(bundle => ({ ...bundle, least: Math.min(...bundle.above, ...bundle.below), most: Math.max(...bundle.above, ...bundle.below) }));
  const turning = spread.filter(({ least, most }) => least < most), straight = spread.filter(({ least, most }) => least === most);
  // Neighbours change places as long as that saves something; each change lowers the sum, so this ends.
  for (let place = 1; place < turning.length;) {
    const [first, second] = [turning[place - 1], turning[place]];
    if (costOfOrder(second, first) < costOfOrder(first, second)) { turning.splice(place - 1, 2, second, first); place = Math.max(1, place - 1); } else place += 1;
  }
  const trackOf = new Map();
  turning.forEach((bundle, place) => {
    // Two that stand beside each other share a track.
    const met = turning.slice(0, place).filter(other => bundle.least <= other.most + FLOW.lines && other.least <= bundle.most + FLOW.lines);
    trackOf.set(bundle.key, Math.max(-1, ...met.map(({ key }) => trackOf.get(key))) + 1);
  });
  const crossings = sumOf(turning, (bundle, place) => sumOf(turning.slice(place + 1), other => costOfOrder(bundle, other)) + straight.filter(({ least }) => isWithin(least, bundle)).length);
  return { trackOf, count: Math.max(-1, ...trackOf.values()) + 1, crossings, bends: sumOf(turning, ({ isDetour }) => isDetour ? 3 : 1) };
}
/** The steps of an arrow from layer to layer: where it leaves the one, where it reaches the next, and the bundle it belongs to, which is shared with the arrows that leave or reach the same node in the same direction. Called by {@link drawnFlow}. */
const stepsOf = ({ span, cells }, portOf, places) => cells.slice(1).map((cell, index) => {
  const isFirst = index === 0, isLast = index === cells.length - 2;
  return {
    above: places.get(cells[index]) + (isFirst ? portOf(span, 'upper') : 0),
    below: places.get(cell) + (isLast ? portOf(span, 'lower') : 0),
    key: [isFirst && `from ${span.upper} ${span.isUp}`, isLast && `to ${span.lower} ${span.isUp}`, span.edge.id].find(Boolean),
    isDetour: !isFirst && !isLast,
  };
});
/** The bundles of lines between each two layers, as {@link turnsOf} takes them. Called by {@link drawnFlow}. @param routes - The arrows with their `steps` and the layer they start in. */
const bundlesOf = (routes, layerCount) => Array.from({ length: layerCount - 1 }, (_unused, room) => {
  const bundles = new Map();
  for (const { steps, start } of routes) {
    const step = steps[room - start];
    if (!step) continue;
    if (!bundles.has(step.key)) bundles.set(step.key, { key: step.key, isDetour: step.isDetour, above: [], below: [] });
    bundles.get(step.key).above.push(step.above);
    bundles.get(step.key).below.push(step.below);
  }
  return [...bundles.values()];
});
/** The arrows of a node to itself at the right side of its box, one below the other, each beside its label. Called by {@link drawnFlow}. */
function loopsOf({ labels }, box) {
  const right = box.x + box.width, heights = labels.map(({ height }) => height + FLOW.padY), top = box.y + (box.height - sumOf(heights, height => height)) / 2;
  return labels.map(({ edge, ...label }, index) => {
    const middle = top + sumOf(heights.slice(0, index), height => height) + heights[index] / 2, reach = right + FLOW.loop;
    return { edge, points: [[right, middle - FLOW.port], [reach, middle - FLOW.port], [reach, middle + FLOW.port], [right, middle + FLOW.port]], label: labelAt(label, reach + FLOW.padX / 2 + label.width / 2, middle) };
  });
}
/** Draws a flow whose cells have their places across it: gives the layers their places along it and leads each arrow through them. Called by {@link flowDrawnIn}. @returns What {@link flowLayoutOf} answers, with the `crossings` and the `bends` of all rooms ({@link turnsOf}). */
function drawnFlow({ layers, routes, parts, portOf, places }, { isSideways }) {
  const cells = layers.flat(), layerOf = new Map(layers.flatMap((layer, index) => layer.map(cell => [cell, index])));
  const stepped = routes.map(route => ({ ...route, start: layerOf.get(route.cells[0]), steps: stepsOf(route, portOf, places) }));
  const turns = bundlesOf(stepped, layers.length).map(turnsOf);
  // Between parts without arrows a layer may hold nothing.
  const depths = layers.map(layer => Math.max(0, ...layer.map(({ depth }) => depth)));
  const rooms = turns.map(({ count }) => count ? FLOW.stub * 2 + (count - 1) * FLOW.track : FLOW.straight);
  // What stands beside each other begins at one line, so that the heads of the arrows do too.
  const starts = layers.map((_layer, index) => FLOW.edge + sumOf(depths.slice(0, index), depth => depth) + sumOf(rooms.slice(0, index), room => room));
  const left = Math.min(...cells.map(cell => places.get(cell) - cell.before)) - FLOW.edge, right = Math.max(...cells.map(cell => places.get(cell) + cell.after)) + FLOW.edge;
  const pointAt = (across, along) => isSideways ? [along, across - left] : [across - left, along];
  const middleOfCell = cell => pointAt(places.get(cell), starts[layerOf.get(cell)] + cell.depth / 2);
  const boxes = new Map(parts.map(part => {
    const [x, y] = middleOfCell(part);
    return [part.id, { x: x - part.width / 2, y: y - part.height / 2, width: part.width, height: part.height, lines: part.lines }];
  }));
  const arrows = stepped.map(({ span, cells: own, steps, start }) => {
    const corners = steps.flatMap(({ above, below, key }, index) => {
      if (above === below) return [];
      const along = starts[start + index] + depths[start + index] + FLOW.stub + turns[start + index].trackOf.get(key) * FLOW.track;
      return [pointAt(above, along), pointAt(below, along)];
    });
    const points = [pointAt(steps[0].above, starts[start] + own[0].depth), ...corners, pointAt(steps.at(-1).below, starts[start + steps.length])];
    const label = own.find(({ kind }) => kind === 'label');
    return { edge: span.edge, points: span.isUp ? points.reverse() : points, label: labelAt(label, ...middleOfCell(label)) };
  });
  const loops = parts.flatMap(part => loopsOf(part, boxes.get(part.id))), [width, height] = pointAt(right, starts.at(-1) + depths.at(-1) + FLOW.edge);
  return {
    boxes, width, height, arrows: [...arrows, ...loops].map(({ points, ...arrow }) => ({ ...arrow, path: roundedPath(points) })),
    crossings: sumOf(turns, own => own.crossings), bends: sumOf(turns, own => own.bends),
  };
}

/** The width in pixels every drawing is laid out for: what an article shows in a window of 1100 px, and in one of 800 px. In a wider window a drawing stays as it is; a narrower one, or a drawing that needs more, scrolls sideways. */
const ROOM = 546;
/** Where the texts of a flow break: with room to spare, and close together. */
const ROOMY = { nodeRoom: 164, labelRoom: 134 }, CLOSE = { nodeRoom: 120, labelRoom: 96 };
/** The ways a flow is tried in: from top to bottom, whole or with its rows broken after three or four nodes, and from left to right. Read by {@link flowLayoutOf}. */
const WAYS = [
  { ...ROOMY, perRow: Infinity }, { ...CLOSE, perRow: Infinity },
  { ...ROOMY, perRow: 3, isLabelFar: true }, { ...CLOSE, perRow: 3, isLabelFar: true }, { ...CLOSE, perRow: 4, isLabelFar: true },
  { ...ROOMY, perRow: Infinity, isSideways: true }, { ...CLOSE, perRow: Infinity, isSideways: true },
];
/**
 * Lays a flow out in one way: its nodes in layers from its starts to its ends, and between two of these a layer in which each arrow has a place of its own for its label, so that a label meets no other line, label or box.
 * Called by {@link flowLayoutOf} for each of {@link WAYS}.
 * @param diagram - The flow's `nodes` and `edges`.
 * @param way - `nodeRoom`, `labelRoom`: where a text breaks; `perRow`: the most nodes beside each other; `isLabelFar`: a label stands where its arrow arrives instead of where it leaves; `isSideways`: from left to right.
 * @returns What {@link drawnFlow} answers.
 */
function flowDrawnIn({ nodes, edges }, way) {
  const order = readingOrderOf(nodes), between = edges.filter(({ from, to }) => from !== to), back = arrowsBackOf(order, between);
  const spans = between.map(edge => back.has(edge) ? { edge, isUp: true, upper: edge.to, lower: edge.from } : { edge, isUp: false, upper: edge.from, lower: edge.to })
    .sort((first, second) => order.indexOf(first.upper) - order.indexOf(second.upper) || order.indexOf(first.lower) - order.indexOf(second.lower) || first.isUp - second.isUp);
  const rows = rowsOf(order, spans, way.perRow), partOf = new Map(nodes.map(node => [node.id, partCellOf(node, edges, way)]));
  const routes = spans.map(span => ({ span, cells: [partOf.get(span.upper), ...laneOf(span, rows, way), partOf.get(span.lower)] }));
  const layers = Array.from({ length: Math.max(...rows.values()) * 2 + 1 }, (_unused, layer) => [
    ...order.filter(id => rows.get(id) * 2 === layer).map(id => partOf.get(id)),
    ...routes.flatMap(({ cells }) => cells.filter(cell => cell.layer === layer)),
  ]);
  const ordered = orderedLayers(layers, routes.flatMap(({ cells }) => cells.slice(1).map((cell, index) => [cells[index], cell]))), portOf = portsOf(routes, ordered);
  // Downwards a page has room for any flow.
  const places = placesAcross(ordered, routes, portOf, way.isSideways ? 1e6 : ROOM - FLOW.edge * 2);
  return drawnFlow({ layers: ordered, routes, parts: [...partOf.values()], portOf, places }, way);
}
/** What keeps a reader from seeing a drawing at a look, counted in pixels of height: that it has to be scrolled sideways, each crossing and each turn, a direction other than the page is read in, siblings that do not stand beside each other, and close texts. Called by {@link flowLayoutOf}. */
const effortOf = ({ width, height, crossings, bends }, { nodeRoom, perRow, isSideways }) => height + crossings * 60 + bends * 15 + ROOMY.nodeRoom - nodeRoom
  + (width > ROOM ? 400 + (width - ROOM) * 5 : 0) + (isSideways ? 100 : 0) + (perRow < Infinity ? 130 : 0);
/**
 * Lays a flow out from its arrows, so that whoever writes it places nothing: of {@link WAYS} the drawing that takes a reader the least effort.
 * Called by `renderWikiDiagrams` for each `flow`.
 * @param diagram - The checked record. Where its nodes have a `row` and a `column`, these say which one is read first and stands left of its siblings, nothing more.
 * @returns `boxes` by node id, `arrows` with their paths and labels, `width` and `height`.
 * @example flowLayoutOf({ nodes: [{ id: 'a', label: 'read' }, { id: 'b', label: 'write' }], edges: [{ id: 'e', from: 'a', to: 'b', label: 'the text' }] }).boxes.get('b').y // => 95
 */
export function flowLayoutOf(diagram) {
  // The arrow of a node to itself stands at the right side of its box, where a flow from left to right goes on.
  const hasLoop = diagram.edges.some(({ from, to }) => from === to);
  const attempts = WAYS.filter(({ isSideways }) => !hasLoop || !isSideways).map(way => {
    const drawing = flowDrawnIn(diagram, way);
    return { drawing, effort: effortOf(drawing, way) };
  });
  return attempts.reduce((best, attempt) => attempt.effort < best.effort ? attempt : best).drawing;
}

/** Distances of a sequence in pixels. `names`: between two names. `sides`: between a message's label and the two lines it stands between. `label`: from a label to its arrow. `messages`: from an arrow to the next label. */
const SEQUENCE = { names: 12, sides: 10, label: 7, messages: 16 };
/** Where the names and the labels of a sequence break, the roomiest first. Called by {@link sequenceLayoutOf}. */
const SEQUENCE_ROOMS = [{ name: 150, label: 150 }, { name: 120, label: 120 }, { name: 100, label: 96 }, { name: 76, label: 76 }];
/** Lays a sequence out with its texts broken at the given rooms: each participant as near to the one before it as the names and the messages between them allow. Called by {@link sequenceLayoutOf}. */
function sequenceAttemptOf({ nodes, edges }, rooms) {
  const names = nodes.map(node => blockOf(linesOf(node.label, rooms.name))), placeOf = new Map(nodes.map((node, index) => [node.id, index]));
  const messages = edges.map(edge => ({ edge, from: placeOf.get(edge.from), to: placeOf.get(edge.to), ...labelBlockOf(edge, rooms.label) }));
  const halfOf = place => names[place].width / 2 + FLOW.padX, middles = [halfOf(0) + FLOW.edge];
  const isLoop = ({ from, to }) => from === to, loopReach = message => FLOW.loop + SEQUENCE.sides + message.width;
  for (let place = 1; place < nodes.length; place += 1) middles.push(Math.max(
    middles[place - 1] + halfOf(place - 1) + SEQUENCE.names + halfOf(place),
    ...messages.filter(message => !isLoop(message) && Math.max(message.from, message.to) === place).map(message => middles[Math.min(message.from, message.to)] + message.width + SEQUENCE.sides * 2),
    ...messages.filter(message => isLoop(message) && message.from === place - 1).map(message => middles[place - 1] + loopReach(message) + SEQUENCE.sides),
  ));
  const last = nodes.length - 1, width = Math.max(middles[last] + halfOf(last), ...messages.filter(message => isLoop(message) && message.from === last).map(message => middles[last] + loopReach(message))) + FLOW.edge;
  return { names, messages, middles, halfOf, isLoop, width };
}
/**
 * Lays out ordered messages between participants, returns and messages of a participant to itself included.
 * Called by `renderWikiDiagrams` for each `sequence`.
 * @param diagram - The checked record; the order of its nodes is that of the columns, the order of its edges that of the messages.
 * @returns `boxes` of the participants by id, `lifelines` below them, `arrows` in the order of the messages, `width` and `height`.
 */
export function sequenceLayoutOf(diagram) {
  const attempts = SEQUENCE_ROOMS.map(rooms => sequenceAttemptOf(diagram, rooms));
  const { names, messages, middles, halfOf, isLoop, width } = attempts.find(attempt => attempt.width <= ROOM) ?? attempts.at(-1);
  const height = Math.max(...names.map(name => name.height)) + FLOW.padY * 2, foot = FLOW.edge + height;
  const boxes = new Map(diagram.nodes.map(({ id }, place) => [id, { x: middles[place] - halfOf(place), y: FLOW.edge, width: halfOf(place) * 2, height, lines: names[place].lines }]));
  let y = foot + SEQUENCE.messages;
  const arrows = messages.map(message => {
    const [from, to] = [middles[message.from], middles[message.to]];
    if (isLoop(message)) {
      const middle = y + Math.max(message.height / 2, FLOW.port);
      y = middle * 2 - y + SEQUENCE.messages;
      return { edge: message.edge, points: [[from, middle - FLOW.port], [from + FLOW.loop, middle - FLOW.port], [from + FLOW.loop, middle + FLOW.port], [from, middle + FLOW.port]], label: labelAt(message, from + FLOW.loop + SEQUENCE.sides + message.width / 2, middle) };
    }
    // Between participants that stand further apart there is room for longer lines.
    const block = labelBlockOf(message.edge, Math.max(message.width, Math.min(WORD_ROOM, Math.abs(to - from) - SEQUENCE.sides * 2))), label = labelAt(block, (from + to) / 2, y + block.height / 2);
    const line = y + block.height + SEQUENCE.label;
    y = line + SEQUENCE.messages;
    return { edge: message.edge, points: [[from, line], [to, line]], label };
  });
  return { boxes, lifelines: middles.map(middle => ({ x: middle, from: foot, to: y })), arrows: arrows.map(arrow => ({ ...arrow, path: roundedPath(arrow.points) })), width, height: y + FLOW.edge };
}
