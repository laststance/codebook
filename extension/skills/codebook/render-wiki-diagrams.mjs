/** Bounds of the diagram records, and `markupExcerpt`: how many characters of a page's content a refusal quotes from the place it names ({@link unreadMarkupOf}) or from the attribute value it names ({@link attributeScriptingClauseOf}). */
const LIMITS = { diagrams: 24, nodes: 24, edges: 64, grid: 8, nodeLabel: 80, edgeLabel: 80, condition: 120, references: 8, markupExcerpt: 40 };
/** Sizes in pixels every drawing shares, whatever its spacing. */
const LAYOUT = { fontSize: 13, lineHeight: 17, labelGap: 8, nodePadding: 14, laneGap: 34, loopWidth: 100 };
/** The room behind the outer edge of a loop in a sequence, so its line is not cut. Read by {@link sequenceOf}. */
const LOOP_EDGE = 2;
/** The widest drawing an article shows without a scroll bar in a window of 1300 px, the narrowest ordinary desktop window. Read by {@link fittingFlowOf} and {@link participantSpacingOf}. */
const ARTICLE_WIDTH = 728;
/** The roomiest spacing of a drawing: two columns of it take exactly {@link ARTICLE_WIDTH}. `columnStride` runs from one column's left edge to the next one's; `nodeCharacters` and `labelCharacters` are where a text wraps; `hasTopRoom` keeps the room of a label above the first row also when none stands there. */
const FULL_SPACING = { margin: 48, nodeWidth: 168, nodeCharacters: 20, columnStride: 464, rowGap: 100, labelCharacters: 22, hasTopRoom: true };
/** What a flow of up to three columns, and one of four, may give up to fit: its margin first, then the width of its nodes. Read by {@link closeSpacingsOf}. */
const CLOSE_NODES = { three: { margin: 24, nodeWidth: 168, nodeCharacters: 20 }, four: { margin: 16, nodeWidth: 140, nodeCharacters: 16 } };
/** Where a label of a close flow wraps and how far its rows stand apart, tried in this order until no label meets another label or a node. */
const CLOSE_LABEL_CHARACTERS = [22, 16, 12], CLOSE_ROW_GAPS = [72, 100];
/** The rows a flow gets that follows its arrows: at most `perRow` nodes beside each other in `columns` columns. Read by {@link arrangementsOf}. */
const ARROW_ROWS = [{ perRow: 3, columns: 3 }, { perRow: 2, columns: 3 }, { perRow: 4, columns: 4 }];
/** How much of the room between two rows an arrow across several rows sinks before it turns, which slants its head. Read by {@link curveBetween}. */
const ARROW_SLANT = .6;
/** How far from the middle of a node's edge an arrow leaves where another one arrives, and that one from the middle on the other side. Read by {@link portsOf}. */
const PORT_OFFSET = 14;
/** How often {@link placedInColumns} goes through the rows again to better their columns. */
const PLACEMENT_PASSES = 4;
/** How many pixels of height a reader gives for one label that no foreign arrow crosses. Read by {@link fittingFlowOf}. */
const CROSSED_LABEL_COST = 150;
/** The inner points of an arrow that are looked at for what it passes: every sixteenth of its way. Read by {@link pointsOn}. */
const ARROW_STEPS = Array.from({ length: 15 }, (_unused, index) => (index + 1) / 16);
const EDGE_KINDS = new Set(['call', 'return', 'data', 'containment', 'branch', 'pending']);
const IDENTIFIER = /^[A-Za-z][\w-]{0,63}$/;

/** Escapes metadata shared by the page and diagram renderers. @example escapeHtml('<name>') // '&lt;name&gt;' */
export const escapeHtml = value => String(value).replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);

/** Rejects misspelled graph fields before rendering can silently ignore them. @example record({ id: 'a' }, ['id'], 'node') */
function record(value, keys, context) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key => !keys.includes(key))) throw new Error(`Invalid ${context} fields.`);
}

/** Bounds readable labels rather than truncating source meaning. @example text('Call service', 80, 'edge label') */
function text(value, maximum, context) {
  if (typeof value !== 'string' || !value.trim() || value.length > maximum || /[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(value)) throw new Error(`Invalid ${context}; use 1–${maximum} characters.`);
}

/** Whether a value is a list that holds something, and at most `maximum` entries. Called by {@link references} and {@link validateDiagram}. @example isFilledList([1], 2) // => true */
const isFilledList = (value, maximum) => Array.isArray(value) && value.length > 0 && value.length <= maximum;
/** Whether a citation names whole lines from 1 on, the last one not before the first. Called by {@link references}. @example hasLineRange({ line: 2, endLine: 4 }) // => true */
const hasLineRange = ({ line, endLine }) => Number.isSafeInteger(line) && Number.isSafeInteger(endLine) && line >= 1 && endLine >= line;
/** Requires explicit cited evidence for each authored graph element. @example references(node.sources, 'node a') */
function references(values, context) {
  if (!isFilledList(values, LIMITS.references)) throw new Error(`${context} needs 1–${LIMITS.references} source references.`);
  for (const reference of values) {
    record(reference, ['path', 'line', 'endLine', 'quote'], `${context} source`);
    if (!hasLineRange(reference)) throw new Error(`${context} needs an explicit source line range.`);
    text(reference.quote, 8000, `${context} source quote`);
  }
}

/** Whether an id is safe in markup and not used yet. Called by {@link validateNode} and {@link validateEdge}. @example isNewId('a', new Set(['a'])) // => false */
const isNewId = (id, used) => typeof id === 'string' && IDENTIFIER.test(id) && !used.has(id);
/** Refuses a flow node outside the grid or in a cell that another one has. Called by {@link validateNode}. */
function validateCell({ row, column }, cells) {
  if (![row, column].every(value => Number.isInteger(value) && value >= 0 && value < LIMITS.grid)) throw new Error('Flow nodes need integer row/column positions in an 8x8 grid.');
  const cell = `${row}:${column}`;
  if (cells.has(cell)) throw new Error('Flow nodes cannot occupy the same grid cell.');
  cells.add(cell);
}
/** Refuses a node with other fields than its kind of diagram has, an id used before, or no evidence. Called by {@link validateDiagram}. @param nodeIds - The ids of the nodes before it, to which its own is added. */
function validateNode(node, isFlow, nodeIds, cells) {
  record(node, isFlow ? ['id', 'label', 'row', 'column', 'sources'] : ['id', 'label', 'sources'], 'diagram node');
  if (!isNewId(node.id, nodeIds)) throw new Error('Diagram node IDs must be safe and distinct.');
  text(node.label, LIMITS.nodeLabel, 'node label'); references(node.sources, `Node ${node.id}`);
  if (isFlow) validateCell(node, cells);
  nodeIds.add(node.id);
}
/** Refuses an edge that joins an unknown node, has an id used before, no known kind, no evidence, or no condition where its kind needs one. Called by {@link validateDiagram}. */
function validateEdge(edge, nodeIds, edgeIds) {
  record(edge, ['id', 'from', 'to', 'label', 'kind', 'condition', 'sources'], 'diagram edge');
  if (!isNewId(edge.id, edgeIds)) throw new Error('Diagram edge IDs must be safe and distinct.');
  if (![edge.from, edge.to].every(id => nodeIds.has(id))) throw new Error(`Edge ${edge.id} references an unknown node.`);
  if (!EDGE_KINDS.has(edge.kind)) throw new Error(`Edge ${edge.id} needs a supported relationship kind.`);
  text(edge.label, LIMITS.edgeLabel, 'edge label'); references(edge.sources, `Edge ${edge.id}`);
  if (edge.condition !== undefined || ['branch', 'pending'].includes(edge.kind)) text(edge.condition, LIMITS.condition, 'edge condition');
  edgeIds.add(edge.id);
}
/** Validates explicit edge identity; node order never creates a relationship. @example validateDiagram({ id, title, caption, kind, nodes, edges }) */
function validateDiagram(diagram) {
  record(diagram, ['id', 'title', 'caption', 'kind', 'nodes', 'edges'], 'diagram');
  if (!isNewId(diagram.id, new Set())) throw new Error('A diagram needs a safe unique id.');
  text(diagram.title, 140, 'diagram title'); text(diagram.caption, 1000, 'diagram caption');
  if (!['flow', 'sequence'].includes(diagram.kind)) throw new Error('Diagram kind must be flow or sequence.');
  if (!isFilledList(diagram.nodes, LIMITS.nodes) || !Array.isArray(diagram.edges) || diagram.edges.length > LIMITS.edges) throw new Error('Split diagrams into at most 24 nodes and 64 edges.');
  const nodeIds = new Set(), cells = new Set(), edgeIds = new Set();
  for (const node of diagram.nodes) validateNode(node, diagram.kind === 'flow', nodeIds, cells);
  for (const edge of diagram.edges) validateEdge(edge, nodeIds, edgeIds);
}

/** How wide a text is drawn, in Latin letters: a wide sign counts two. Called by {@link wrap}, {@link wrappedWord} and {@link labelAt}. @example letterWidthOf('a漢') // => 3 */
const letterWidthOf = value => [...value].reduce((sum, character) => sum + (character.codePointAt(0) > 255 ? 2 : 1), 0);
/** A word that begins a line, over as many lines as it needs: at a PascalCase boundary where one fits, else at a character, so an oversized or wide-script token still remains complete. Called by {@link wrap}. @returns Its lines; the last one may go on. @example wrappedWord('RenderPendingResponse', 14) // => ['RenderPending', 'Response'] */
function wrappedWord(word, maximum) {
  const lines = [''];
  const isFull = part => lines.at(-1) !== '' && letterWidthOf(lines.at(-1) + part) > maximum;
  for (const segment of word.split(/(?<=[a-z\d])(?=[A-Z])/u)) {
    if (isFull(segment)) lines.push('');
    for (const character of segment) {
      if (isFull(character)) lines.push('');
      lines[lines.length - 1] += character;
    }
  }
  return lines;
}
/** Keeps ordinary words intact when graph text wraps; long tokens still fit without dropping characters. @example wrap('Read source', 20) // ['Read source'] */
function wrap(value, maximum) {
  const lines = [];
  for (const word of value.replace(/\s+/g, ' ').trim().split(' ')) {
    const line = lines.at(-1);
    if (line !== undefined && letterWidthOf(`${line} ${word}`) <= maximum) { lines[lines.length - 1] += ` ${word}`; continue; }
    // Preserve a boundary space on the prior SVG line; concatenated text must still read correctly.
    if (line !== undefined) lines[lines.length - 1] += ' ';
    lines.push(...wrappedWord(word, maximum));
  }
  return lines;
}

/** Keeps an operation and its condition in one edge-owned text block. @example edgeLines({ label: 'render', condition: 'pending' }, 22) // => ['render', 'When pending'] */
function edgeLines(edge, characters) { return [...wrap(edge.label, characters), ...(edge.condition ? wrap(`When ${edge.condition}`, characters) : [])]; }

/** Emits escaped, visible SVG text for the same record as its path. @example svgText(['Call'], 50, 20) */
function svgText(lines, x, y, anchor = 'middle') {
  return `<text x="${x}" y="${y}" text-anchor="${anchor}" fill="var(--text)" font-size="${LAYOUT.fontSize}">${lines.map((line, index) => `<tspan x="${x}" dy="${index ? LAYOUT.lineHeight : 0}">${escapeHtml(line)}</tspan>`).join('')}</text>`;
}

/** Draws a named participant without deriving calls from its position. @example nodeSvg(node, { x: 48, y: 48, width: 168, height: 62, lines: ['Store'] }) */
function nodeSvg(node, box) {
  return `<g data-node-id="${node.id}"><rect x="${box.x}" y="${box.y}" width="${box.width}" height="${box.height}" rx="5" fill="var(--panel)" stroke="var(--border)"/>${svgText(box.lines, box.x + box.width / 2, box.y + LAYOUT.nodePadding + LAYOUT.fontSize)}</g>`;
}

/** The label of an arrow: its lines, the place of its first line, and the opaque box behind them, wide enough for the widest letters. Called by {@link flowArrowOf}, {@link loopOf} and {@link sequenceOf}. @example labelAt(['Read data'], 364, 61).box // => { x: 315.88, y: 46, width: 96.24, height: 18 } */
function labelAt(lines, x, y) {
  const longest = Math.max(...lines.map(letterWidthOf));
  const width = longest * LAYOUT.fontSize * .72 + 12;
  return { lines, x, y, box: { x: x - width / 2, y: y - LAYOUT.fontSize - 2, width, height: lines.length * LAYOUT.lineHeight + 1 } };
}

/** Binds path, operation and condition to one edge ID, including reverse and pending paths. @example edgeSvg({ edge, path: 'M0 0 H9', label: labelAt(['Read'], 100, 80) }, prefix) */
function edgeSvg({ edge, path, label }, prefix) {
  const dashed = ['return', 'pending'].includes(edge.kind) ? ' stroke-dasharray="5 4"' : '';
  const accessibleLabel = `${edge.label}${edge.condition ? `; when ${edge.condition}` : ''}`;
  const { box } = label;
  // The opaque label backing keeps the edge operation legible where its own connector crosses it.
  const backing = `<rect x="${box.x}" y="${box.y}" width="${box.width}" height="${box.height}" rx="3" fill="var(--bg)"/>`;
  return `<g data-edge-id="${edge.id}" data-from="${edge.from}" data-to="${edge.to}" data-kind="${edge.kind}" role="group" aria-label="${escapeHtml(accessibleLabel)}"><path d="${path}" fill="none" stroke="var(--link)" stroke-width="1.5"${dashed} marker-end="url(#${prefix}-arrow)"/>${backing}${svgText(label.lines, label.x, label.y)}</g>`;
}

/** The boxes of a diagram's nodes, all as high as the one with the most lines. Called by {@link flowDrawing} and {@link sequenceOf}. @param placeOf - Answers a node's left and top edge from the boxes' height. @returns The boxes by node id. */
function nodeBoxesOf(nodes, spacing, placeOf) {
  const lines = new Map(nodes.map(node => [node.id, wrap(node.label, spacing.nodeCharacters)]));
  const height = Math.max(...[...lines.values()].map(own => own.length)) * LAYOUT.lineHeight + LAYOUT.nodePadding * 2;
  return new Map(nodes.map((node, index) => [node.id, { ...placeOf(node, index, height), width: spacing.nodeWidth, height, lines: lines.get(node.id) }]));
}

/** Names the gap between rows an edge's label sits in: above its row for a horizontal edge, the gap it leaves its source node through for a vertical one. Called by {@link labelBandOf} and {@link flowArrowOf}. @example gapRowOf({ row: 0, column: 0 }, { row: 2, column: 0 }) // => 0 */
const gapRowOf = (from, to) => (to.row > from.row ? from.row : from.row - 1);

/** Names the label band an edge's label stacks in: every label with one midpoint (the column sum fixes it) in one gap between rows shares a band, horizontal and vertical edges alike, so labels of different edges never share a place. Called by {@link labelBandsOf} and {@link flowArrowOf}. @example labelBandOf({ row: 0, column: 0 }, { row: 0, column: 1 }) // => 'band:1:-1' */
const labelBandOf = (from, to) => `band:${from.column + to.column}:${gapRowOf(from, to)}`;

/** Stacks the labels of a flow in their bands ({@link labelBandOf}). Called by {@link flowDrawing}. @returns `groups`: the edges of each band in record order; `crossed`: the bands a vertical edge crosses, which stack in the middle of their gap, while a band of a row's horizontal edges alone keeps the row's reserved place above its nodes; `height`: the room the highest stack needs. */
function labelBandsOf(edges, cells, characters) {
  const groups = new Map(), crossed = new Set();
  for (const edge of edges) {
    // A self-loop has its own label place above its node.
    if (edge.from === edge.to) continue;
    const from = cells.get(edge.from), to = cells.get(edge.to), band = labelBandOf(from, to);
    groups.set(band, [...groups.get(band) ?? [], edge]);
    if (from.row !== to.row) crossed.add(band);
  }
  const heightOf = edge => edgeLines(edge, characters).length * LAYOUT.lineHeight;
  const stackHeights = [...groups.values()].map(group => group.reduce((height, edge) => height + heightOf(edge), (group.length - 1) * LAYOUT.labelGap));
  return { groups, crossed, height: Math.max(LAYOUT.lineHeight, ...edges.map(heightOf), ...stackHeights) };
}

/** The curve of an arrow that leaves a node at its right edge and comes back to it, wider for each further one of the node, with its label above the node. Called by {@link flowDrawing}. */
function loopOf(edge, box, siblings, spacing, labelHeight) {
  const right = box.x + box.width, top = box.y + box.height / 4, bottom = box.y + box.height * 3 / 4;
  const offset = LAYOUT.loopWidth + siblings.indexOf(edge) * (LAYOUT.loopWidth + box.width);
  const label = labelAt(edgeLines(edge, spacing.labelCharacters), right + offset, box.y - labelHeight + LAYOUT.fontSize);
  return { edge, curve: [[right, top], [right + offset, top], [right + offset, bottom], [right, bottom]], label };
}

/** Where an arrow inside a row starts and ends: in the middle of the two nodes' sides that face each other. Called by {@link curveBetween}. @example levelEndsOf(left, right) // => [[216, 87.5], [512, 87.5]] */
const levelEndsOf = (from, to) => {
  const middleY = from.y + from.height / 2;
  return to.x > from.x ? [[from.x + from.width, middleY], [to.x, middleY]] : [[from.x, middleY], [to.x + to.width, middleY]];
};
/** Where an arrow between two rows starts and ends: at the edges of the two nodes that face each other. Called by {@link curveBetween}. @param ports - How far from the middle of those edges ({@link portsOf}). @example uprightEndsOf(upper, lower, { start: 0, end: 0 }) // => [[132, 110], [596, 227]] */
const uprightEndsOf = (from, to, ports) => {
  const startX = from.x + from.width / 2 + ports.start, endX = to.x + to.width / 2 + ports.end;
  return to.y > from.y ? [[startX, from.y + from.height], [endX, to.y]] : [[startX, from.y], [endX, to.y + to.height]];
};
/** The curve between two nodes: level inside a row, from the lower edge to the upper one between rows. Between columns it arrives at an angle that shows where its head points: upright from a neighbouring row, slanted across more rows, where it passes the nodes in between through the gap beside them. Called by {@link flowArrowOf}. @param gap - The room between two rows. @param lane - How far arrows between the same two nodes keep apart. @param ports - Where on the nodes' edges the arrow starts and ends ({@link portsOf}). @returns Its start, the two points that bend it, and its end. */
function curveBetween(from, to, gap, lane, ports) {
  const isLevel = from.y === to.y, [start, end] = isLevel ? levelEndsOf(from, to) : uprightEndsOf(from, to, ports);
  const middleX = (start[0] + end[0]) / 2, middleY = (start[1] + end[1]) / 2, fall = end[1] - start[1];
  if (isLevel) return [start, [middleX, middleY + lane], [middleX, middleY + lane], end];
  if (Math.abs(fall) <= gap && start[0] !== end[0]) return [start, [start[0] + lane, middleY], [end[0] + lane, middleY], end];
  // An arrow straight down needs no slant: only its lane bends it.
  const slant = start[0] === end[0] ? 0 : Math.sign(fall) * gap * ARROW_SLANT;
  return [start, [middleX + lane, start[1] + slant], [middleX + lane, end[1] - slant], end];
}

/** Which edge of a node an arrow between two rows touches there, and how. Called by {@link portsOf}. @example touchOf('a', { from: 'a', to: 'b' }, cells) // => { side: 'lower', isLeaving: true } */
const touchOf = (id, edge, cells) => ({ side: cells.get(edge.from === id ? edge.to : edge.from).row > cells.get(id).row ? 'lower' : 'upper', isLeaving: edge.from === id });

/** How far from the middle of its nodes' edges an arrow between two rows starts and ends: in the middle, except where one arrow leaves an edge and another arrives at it. There the two keep apart, or they read as one arrow with two heads. Called by {@link flowArrowOf}. @example portsOf({ from: 'a', to: 'b' }, [there, back], cells) // => { start: -14, end: -14 } */
function portsOf(edge, edges, cells) {
  const offsetAt = id => {
    const own = touchOf(id, edge, cells), columnOf = other => cells.get(other.from === id ? other.to : other.from).column;
    const touching = edges.filter(other => other.from !== other.to && (other.from === id || other.to === id) && cells.get(other.from).row !== cells.get(other.to).row && touchOf(id, other, cells).side === own.side);
    const [leaving, arriving] = [true, false].map(isLeaving => touching.filter(other => touchOf(id, other, cells).isLeaving === isLeaving).map(columnOf));
    if (!leaving.length || !arriving.length) return 0;
    const average = columns => columns.reduce((sum, column) => sum + column, 0) / columns.length;
    // The side the leaving arrows go to; where both go the same way, an arrow stays on one side at both of its ends.
    const isLeavingLeft = average(leaving) === average(arriving) ? own.side === 'lower' : average(leaving) < average(arriving);
    return isLeavingLeft === own.isLeaving ? -PORT_OFFSET : PORT_OFFSET;
  };
  return { start: offsetAt(edge.from), end: offsetAt(edge.to) };
}

/** An arrow of a flow with its curve and the place of its label in the label's band. Called by {@link flowDrawing}. @param context - The grid cells, the node boxes, the label bands ({@link labelBandsOf}), the first row's upper edge, the distance between rows and the spacing. */
function flowArrowOf(edge, edges, { cells, boxes, bands, top, rowStride, spacing }) {
  const from = boxes.get(edge.from), to = boxes.get(edge.to), fromCell = cells.get(edge.from), toCell = cells.get(edge.to);
  const siblings = edges.filter(candidate => candidate.from === edge.from && candidate.to === edge.to || candidate.from === edge.to && candidate.to === edge.from);
  if (edge.from === edge.to) return loopOf(edge, from, siblings, spacing, bands.height);
  const lane = (siblings.indexOf(edge) - (siblings.length - 1) / 2) * LAYOUT.laneGap;
  // Horizontal labels stand at the bottom of the row's reserved band, close to their connector and clear of both nodes; a vertical label stacks in the gap next to the node it leaves, so an edge across several rows never puts its label on a node between. A horizontal label whose midpoint a vertical edge also crosses in the gap above its row joins that stack.
  const band = labelBandOf(fromCell, toCell), group = bands.groups.get(band);
  const heightOf = own => own.reduce((height, { length }) => height + length * LAYOUT.lineHeight + LAYOUT.labelGap, 0), lines = group.map(own => edgeLines(own, spacing.labelCharacters));
  const priorHeight = heightOf(lines.slice(0, group.indexOf(edge))), groupHeight = heightOf(lines) - LAYOUT.labelGap;
  const gapMiddleY = top + gapRowOf(fromCell, toCell) * rowStride + from.height + (rowStride - from.height) / 2;
  const labelY = bands.crossed.has(band) ? gapMiddleY - bands.height / 2 + priorHeight : from.y - groupHeight + LAYOUT.fontSize + priorHeight;
  const labelX = (from.x + to.x + from.width) / 2 + (from.y === to.y ? 0 : lane);
  return { edge, curve: curveBetween(from, to, rowStride - from.height, lane, portsOf(edge, edges, cells)), label: labelAt(lines[group.indexOf(edge)], labelX, labelY) };
}

/** Lays a flow's nodes into the given grid cells and its arrows between them, without inferring temporal order. Called by {@link fittingFlowOf} and {@link placedInColumns}. @param cells - The row and column of each node by its id. @param spacing - The sizes to draw with, such as {@link FULL_SPACING}. @returns `boxes` by node id, `arrows` with their curves and labels, and the drawing's `width` and `height`. */
function flowDrawing({ nodes, edges }, cells, spacing) {
  const bands = labelBandsOf(edges, cells, spacing.labelCharacters);
  const hasLabelOnTop = edges.some(edge => gapRowOf(cells.get(edge.from), cells.get(edge.to)) < 0);
  const top = spacing.margin + (spacing.hasTopRoom || hasLabelOnTop ? bands.height : 0);
  let rowStride = 0;
  const boxes = nodeBoxesOf(nodes, spacing, (node, _index, height) => {
    rowStride = height + bands.height + spacing.rowGap;
    const { row, column } = cells.get(node.id);
    return { x: spacing.margin + column * spacing.columnStride, y: top + row * rowStride };
  });
  const arrows = edges.map(edge => flowArrowOf(edge, edges, { cells, boxes, bands, top, rowStride, spacing }))
    .map(arrow => ({ ...arrow, path: `M${arrow.curve[0].join(' ')} C${arrow.curve.slice(1).flat().join(' ')}` }));
  const drawn = [...boxes.values()];
  const width = Math.max(...drawn.map(box => box.x + box.width + spacing.margin), ...arrows.map(({ label }) => Math.ceil(label.box.x + label.box.width)));
  return { boxes, arrows, width, height: Math.max(...drawn.map(box => box.y + box.height)) + spacing.margin };
}

/** Points on the inner part of an arrow's curve. Called by {@link faultsOf}. @example pointsOn([[0, 0], [0, 0], [16, 0], [16, 0]])[7] // => [8, 0] */
const pointsOn = ([start, first, second, end]) => ARROW_STEPS.map(step => {
  const back = 1 - step, weights = [back ** 3, 3 * step * back ** 2, 3 * step ** 2 * back, step ** 3];
  return [0, 1].map(axis => weights[0] * start[axis] + weights[1] * first[axis] + weights[2] * second[axis] + weights[3] * end[axis]);
});
/** Whether a point lies inside a box. Called by {@link faultsOf}. @example isInside([5, 5], { x: 0, y: 0, width: 10, height: 10 }) // => true */
const isInside = ([x, y], box) => x > box.x && x < box.x + box.width && y > box.y && y < box.y + box.height;
/** Whether two boxes cover a common area. Called by {@link faultsOf}. @example doMeet({ x: 0, y: 0, width: 10, height: 10 }, { x: 9, y: 9, width: 5, height: 5 }) // => true */
const doMeet = (first, second) => first.x < second.x + second.width && second.x < first.x + first.width && first.y < second.y + second.height && second.y < first.y + first.height;

/** How many labels of other arrows each arrow of a flow passes. Called by {@link faultsOf} and {@link withPassingArrowsFirst}. @example labelsPassedBy([arrow]) // => [0] */
const labelsPassedBy = arrows => arrows.map(({ curve }) => {
  const points = pointsOn(curve);
  return arrows.filter(other => other.curve !== curve && points.some(point => isInside(point, other.label.box))).length;
});

/** Draws the arrows that pass other labels first, so those labels stand on top of them instead of being struck through. Called by {@link fittingFlowOf}. @example withPassingArrowsFirst(drawing).arrows[0] // the arrow that passes the most labels */
function withPassingArrowsFirst(drawing) {
  const passed = labelsPassedBy(drawing.arrows);
  return { ...drawing, arrows: drawing.arrows.map((arrow, index) => ({ arrow, passed: passed[index] })).sort((first, second) => second.passed - first.passed).map(({ arrow }) => arrow) };
}

/**
 * What a reader would misread in a laid out flow. An arrow that passes behind a node looks like two arrows, one into that node and one out of it, so the drawing tells a relationship the record does not hold.
 * Called by {@link fittingFlowOf} and {@link placedInColumns}.
 * @returns `hidden`: the arrows that pass behind a node they neither leave nor reach; `met`: the labels that meet a node, another label or the drawing's left edge; `crossed`: how often an arrow passes another arrow's label.
 */
function faultsOf({ boxes, arrows }) {
  const labels = arrows.map(({ label }) => label.box), points = arrows.map(({ curve }) => pointsOn(curve));
  const isHidden = ({ edge }, index) => [...boxes].some(([id, box]) => id !== edge.from && id !== edge.to && points[index].some(point => isInside(point, box)));
  const isMet = (box, index) => box.x < 0 || [...boxes.values(), ...labels.slice(index + 1)].some(other => doMeet(box, other));
  return { hidden: arrows.filter(isHidden).length, met: labels.filter(isMet).length, crossed: labelsPassedBy(arrows).reduce((sum, passed) => sum + passed, 0) };
}

/** The closer spacings a flow of so many columns may take, the roomiest first; none for more than four columns, whose nodes would stand too close for an arrow between them. Called by {@link fittingFlowOf} and {@link placedInColumns}. @example closeSpacingsOf(3)[0].columnStride // => 256 */
function closeSpacingsOf(columns) {
  if (columns > 4) return [];
  const nodes = columns === 4 ? CLOSE_NODES.four : CLOSE_NODES.three;
  const columnStride = Math.floor((ARTICLE_WIDTH - 2 * nodes.margin - nodes.nodeWidth) / (columns === 4 ? 3 : 2));
  return CLOSE_LABEL_CHARACTERS.flatMap(labelCharacters => CLOSE_ROW_GAPS.map(rowGap => ({ ...nodes, columnStride, labelCharacters, rowGap })));
}

/** How many columns a flow's cells reach. Called by {@link fittingFlowOf}. @example columnCountOf(new Map([['a', { row: 0, column: 2 }]])) // => 3 */
const columnCountOf = cells => Math.max(...[...cells.values()].map(cell => cell.column)) + 1;

/** The ids of a flow's nodes as the record's own grid is read, row after row. Called by {@link rowsByArrows} and {@link arrangementsOf}. @example readingOrderOf([{ id: 'b', row: 1, column: 0 }, { id: 'a', row: 0, column: 0 }]) // => ['a', 'b'] */
const readingOrderOf = nodes => [...nodes].sort((first, second) => first.row - second.row || first.column - second.column).map(node => node.id);

/** The nodes of a flow in rows that follow its arrows: each node stands below every node that leads to it, side by side in reading order ({@link readingOrderOf}), at most `perRow` in one row. An arrow to a node that stands earlier in that order leads back, so it sets no row. Called by {@link arrangementsOf}. @example rowsByArrows(diagram, 3) // => [['map'], ['state', 'actions'], ['reducer']] */
function rowsByArrows({ nodes, edges }, perRow) {
  const order = readingOrderOf(nodes), depths = new Map();
  // Every node that leads to this one and stands before it has its depth already.
  for (const id of order) depths.set(id, Math.max(0, ...edges.filter(edge => edge.to === id && depths.has(edge.from)).map(edge => depths.get(edge.from) + 1)));
  return Array.from({ length: Math.max(...depths.values()) + 1 }, (_unused, depth) => order.filter(id => depths.get(id) === depth))
    .flatMap(level => Array.from({ length: Math.ceil(level.length / perRow) }, (_unused, index) => level.slice(index * perRow, (index + 1) * perRow)));
}

/** Every way to put so many nodes of a row into the columns, one node a column. Called by {@link placedInColumns}. @example placementsOf(1, 3) // => [[0], [1], [2]] */
const placementsOf = (count, columns) => count === 0 ? [[]] : placementsOf(count - 1, columns).flatMap(taken => Array.from({ length: columns }, (_unused, column) => column).filter(column => !taken.includes(column)).map(column => [...taken, column]));

/** Gives the nodes of each row their columns: row after row the placement with the fewest faults ({@link faultsOf}), then the shortest arrows, until nothing gets better. Called by {@link arrangementsOf}. @returns The grid cells by node id, the leftmost column used being 0. */
function placedInColumns(diagram, rows, columns) {
  const [spacing] = closeSpacingsOf(columns), placed = rows.map(row => row.map((_id, column) => column));
  const cellsOf = () => new Map(rows.flatMap((row, index) => row.map((id, place) => [id, { row: index, column: placed[index][place] }])));
  const costOf = () => {
    const cells = cellsOf(), { hidden, met, crossed } = faultsOf(flowDrawing(diagram, cells, spacing));
    return hidden * 1e6 + met * 1e4 + crossed * 1e2 + diagram.edges.reduce((sum, edge) => sum + Math.abs(cells.get(edge.from).column - cells.get(edge.to).column), 0);
  };
  let cost = costOf();
  const tryRow = (index, placement) => {
    const before = placed[index]; placed[index] = placement;
    const tried = costOf();
    if (tried < cost) cost = tried; else placed[index] = before;
  };
  for (let pass = 0, last = Infinity; pass < PLACEMENT_PASSES && cost < last; pass += 1) {
    last = cost;
    rows.forEach((row, index) => { for (const placement of placementsOf(row.length, columns)) tryRow(index, placement); });
  }
  const leftmost = Math.min(...placed.flat());
  return new Map([...cellsOf()].map(([id, cell]) => [id, { ...cell, column: cell.column - leftmost }]));
}

/** Other grids for a flow, which say the same because a grid is layout only: its nodes in reading order, three in a row, then rows that follow the arrows. Called by {@link fittingFlowOf}. */
const arrangementsOf = diagram => [
  new Map(readingOrderOf(diagram.nodes).map((id, index) => [id, { row: Math.floor(index / 3), column: index % 3 }])),
  ...ARROW_ROWS.map(({ perRow, columns }) => placedInColumns(diagram, rowsByArrows(diagram, perRow), columns)),
];

/**
 * The drawing of a flow. The record's own grid at full spacing stays when it fits the article, no arrow passes behind a node and no label is covered. Otherwise the same grid is tried closer together, then the other grids ({@link arrangementsOf}). Of all of them a drawing without a hidden arrow comes first, then one that fits the article, then the one that is read soonest: a low one whose arrows cross few labels. The text keeps its size in all of them. When nothing better is found, the drawing stays as wide as its grid and scrolls.
 * Why: a chat that fills many pages with one script lays every flow out by the same formula, and a third column stood outside the article.
 * Called by {@link renderWikiDiagrams} for each `flow`.
 * @param diagram - A record {@link validateDiagram} has accepted.
 * @returns What {@link flowDrawing} answers.
 * @example fittingFlowOf(fourNodesInThreeColumns).width // => 728
 */
function fittingFlowOf(diagram) {
  const cells = new Map(diagram.nodes.map(({ id, row, column }) => [id, { row, column }])), full = flowDrawing(diagram, cells, FULL_SPACING);
  const judged = drawing => { const { hidden, met, crossed } = faultsOf(drawing); return { drawing, hidden, met, isWide: Number(drawing.width > ARTICLE_WIDTH), cost: drawing.height + crossed * CROSSED_LABEL_COST }; };
  const own = judged(full);
  if (!own.isWide && !own.hidden && !own.met) return withPassingArrowsFirst(full);
  const closer = [cells, ...arrangementsOf(diagram)].flatMap(grid => closeSpacingsOf(columnCountOf(grid)).map(spacing => judged(flowDrawing(diagram, grid, spacing))));
  // The sort is stable: of two drawings that are equally good the earlier one, closer to the record's own grid, is taken.
  const [best] = [own, ...closer.filter(({ met }) => !met)].sort((first, second) => first.hidden - second.hidden || first.met - second.met || first.isWide - second.isWide || first.cost - second.cost);
  return withPassingArrowsFirst(best.drawing);
}

/** How far the participants of a sequence stand apart: as far as full spacing while they fit the article, else closer, with narrower nodes from the fourth one on. From the seventh on they keep the distance of six and the drawing scrolls. Called by {@link sequenceOf}. @param count - How many participants there are. @param loopRoom - The room a message of the last participant to itself needs at the right. @example participantSpacingOf(3, 0).columnStride // => 256 */
function participantSpacingOf(count, loopRoom) {
  if (FULL_SPACING.margin * 2 + (count - 1) * FULL_SPACING.columnStride + FULL_SPACING.nodeWidth + loopRoom <= ARTICLE_WIDTH) return FULL_SPACING;
  const nodes = [CLOSE_NODES.three, CLOSE_NODES.four, { margin: 12, nodeWidth: 120, nodeCharacters: 14 }, { margin: 12, nodeWidth: 104, nodeCharacters: 12 }][Math.min(3, Math.max(0, count - 3))];
  const gaps = Math.min(5, Math.max(1, count - 1));
  return { ...nodes, columnStride: Math.min(FULL_SPACING.columnStride, Math.floor((ARTICLE_WIDTH - loopRoom - 2 * nodes.margin - nodes.nodeWidth) / gaps)) };
}

/** Where the label of a message wraps: at the distance its participants stand apart, so that it stays between their lines, but not before the twelfth character, or words would break. Called by {@link sequenceOf}. @example messageCharactersOf(185) // => 17 */
const messageCharactersOf = distance => Math.min(FULL_SPACING.labelCharacters, Math.max(12, Math.floor((distance - 22) / (LAYOUT.fontSize * .72))));

/** Lays out ordered messages between explicit participants, including returns and self calls. Called by {@link renderWikiDiagrams} for each `sequence`. @returns `boxes` of the participants, `lifelines` below them, `arrows` in message order, and the drawing's `width` and `height`. */
function sequenceOf({ nodes, edges }) {
  const last = nodes.at(-1).id, hasLastLoop = edges.some(edge => edge.from === last && edge.to === last);
  const spacing = participantSpacingOf(nodes.length, hasLastLoop ? LAYOUT.loopWidth : 0);
  const boxes = nodeBoxesOf(nodes, spacing, (_node, index) => ({ x: spacing.margin + index * spacing.columnStride, y: FULL_SPACING.margin }));
  const centerOf = id => boxes.get(id).x + spacing.nodeWidth / 2, { y: top, height } = boxes.get(last);
  let y = top + height + FULL_SPACING.margin;
  const arrows = edges.map(edge => {
    const from = centerOf(edge.from), to = centerOf(edge.to), isLoop = edge.from === edge.to;
    const lines = edgeLines(edge, messageCharactersOf(isLoop ? spacing.columnStride : Math.abs(to - from)));
    const label = labelAt(lines, isLoop ? from + LAYOUT.loopWidth / 2 : (from + to) / 2, y);
    y += lines.length * LAYOUT.lineHeight + LAYOUT.nodePadding;
    const path = isLoop ? `M${from} ${y} h${LAYOUT.loopWidth} v${LAYOUT.laneGap} h-${LAYOUT.loopWidth}` : `M${from} ${y} H${to}`;
    y += FULL_SPACING.margin + (isLoop ? LAYOUT.laneGap : 0);
    // A loop reaches further than a short label above it.
    return { edge, path, label, right: Math.max(label.box.x + label.box.width, isLoop ? from + LAYOUT.loopWidth + LOOP_EDGE : 0) };
  });
  const lifelines = nodes.map(node => `<path d="M${centerOf(node.id)} ${top + height} V${y}" stroke="var(--border)" stroke-dasharray="4 4"/>`);
  const width = Math.max(centerOf(last) + spacing.nodeWidth / 2 + spacing.margin, ...arrows.map(({ right }) => Math.ceil(right)));
  return { boxes, lifelines, arrows, width, height: y + FULL_SPACING.margin };
}

/** Draws a laid out diagram: the lifelines of a sequence below everything, the nodes of a flow above its arrows. Called by {@link renderWikiDiagrams}. @returns The SVG's content with its width and height. */
function drawingSvg(diagram, { boxes, arrows, lifelines = [], width, height }, prefix) {
  const nodes = diagram.nodes.map(node => nodeSvg(node, boxes.get(node.id))).join(''), messages = arrows.map(arrow => edgeSvg(arrow, prefix)).join('');
  return { width, height, content: lifelines.length ? nodes + lifelines.join('') + messages : messages + nodes };
}

/** A comment of authored HTML as a browser reads it: it ends at `-->` or at `--!>`, at once when it is `<!-->` or `<!--->`, and otherwise never: a browser then reads everything after its start as comment, up to the end of the document. */
const COMMENT = /<!--(?:-?>|[\s\S]*?(?:--!?>|$))/;
/** A start tag of authored HTML, read up to the `>` that ends it as a browser reads it: a quoted attribute value may hold a `>`, and a `<` inside the tag is a character of it (a bare attribute value `<!--` starts no comment). Text and an escaped code example hold no `<` before a letter, so they are never read as a tag. */
const START_TAG = /<[A-Za-z][^>"']*(?:(?:"[^"]*"|'[^']*')[^>"']*)*>/;
/** A comment or a start tag of authored HTML, the two things {@link withAttributeValues} and {@link scriptingClauseOf} tell apart from text. A comment is passed over whole, so an element inside it is no element of the page. */
const COMMENT_OR_START_TAG = new RegExp(`${COMMENT.source}|${START_TAG.source}`, 'g');
/** White space inside a tag is what a browser separates at there: tab, line feed, form feed, carriage return and space. Another space character (a no-break space) is a character of a name or of a bare value, so the patterns below name these five and never JavaScript's wider class. */
/** One attribute of a start tag, read in the order a browser reads them: what stands before its name (spaces, a slash, or nothing after a closing quote), its name, and, when it has a value, its equals sign and the value in double quotes, in single quotes or bare. */
const ATTRIBUTE = /([\t\n\f\r /]*)([^\t\n\f\r "'<>/=]+)(?:([\t\n\f\r ]*=[\t\n\f\r ]*)(?:"([^"]*)"|'([^']*)'|([^\t\n\f\r "'=<>`]+)))?/g;
/** A character reference in an attribute value: decimal, hexadecimal, or one of the five named ones an author writes into an address or an id. */
const CHARACTER_REFERENCE = /&(?:#(\d+)|#[xX]([0-9a-fA-F]+)|(amp|lt|gt|quot|apos));/g;
const NAMED_CHARACTERS = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
/** The character a numeric reference names; the replacement character for a number that names none. Called by {@link attributeText}. @example referencedCharacter('45', 10) // => '-' */
const referencedCharacter = (digits, radix) => { const codePoint = Number.parseInt(digits, radix); return codePoint > 0 && codePoint <= 0x10ffff ? String.fromCodePoint(codePoint) : '�'; };
/** Reads an attribute value as a browser does: every character reference becomes its character, so an id or an address written with an entity compares as the text it means. Called by {@link withAttributeValues} and {@link attributeScriptingClauseOf}. @example attributeText('a&amp;b.html#qa&#45;form') // => 'a&b.html#qa-form' */
const attributeText = value => value.replace(CHARACTER_REFERENCE, (_reference, decimal, hexadecimal, name) => NAMED_CHARACTERS[name] ?? referencedCharacter(decimal ?? hexadecimal, decimal === undefined ? 16 : 10));
/** An attribute's value as written, in whichever of the three forms {@link ATTRIBUTE} matched it. Called by {@link withAttributeValues} and {@link attributesOf}. @example writtenValue(undefined, 'a', undefined) // => 'a' */
const writtenValue = (double, single, bare) => double ?? single ?? bare;
/** What the publisher reads exactly as a browser does at a `<` of authored HTML, tried at that `<` alone: a comment that ends; an end tag; a start tag (the first group; the slash that closes it at once, if it has one, is the second) whose attributes are separated by spaces or follow a closing quote and whose values are quoted, or bare without a character a browser takes for an error there (a quotation mark, `<`, `=` or a backtick); or a `<` before a character that starts no tag, which is text. Anything else at a `<` (`<?`, `<!` without `--`, a CDATA section, a quote that is no attribute's value, a tag or a quoted value that never ends, an end tag with an attribute) a browser reads by rules this publisher does not follow. */
const READ_EXACTLY = /<!--(?:-?>|[\s\S]*?--!?>)|<\/[A-Za-z][A-Za-z0-9:._-]*[\t\n\f\r ]*>|(<[A-Za-z][A-Za-z0-9:._-]*(?:(?:[\t\n\f\r ]+|(?<=["']))[^\t\n\f\r "'<>/=]+(?:[\t\n\f\r ]*=[\t\n\f\r ]*(?:"[^"]*"|'[^']*'|[^\t\n\f\r "'<>=`]+))?)*[\t\n\f\r ]*(\/?)>)|<(?![A-Za-z!/?])/y;
/** The attributes of a start tag as {@link ATTRIBUTE} reads them: for each its name in lower case and its value as written (an empty text without one). Called by {@link isTagReadExactly} and {@link tagScriptingClauseOf}. @example attributesOf('<h2 id="a" hidden>') // => [['id', 'a'], ['hidden', '']] */
const attributesOf = tag => [...tag.slice(tag.search(/[\t\n\f\r />]/)).matchAll(ATTRIBUTE)].map(([, , name, , double, single, bare]) => [name.toLowerCase(), writtenValue(double, single, bare) ?? '']);
/** Whether an id is written so that the publisher reads the text a browser reads: plain, or with the character references {@link attributeText} reads. Another reference (`&lowbar;`, or `&#45` without its semicolon) a browser turns into a character the publisher would not see. An ampersand that can begin no reference is text for both: before a digit of `&#` or `&#x` a browser reads a number, and a name of its table of references has two characters at least and begins with a letter, so `&` before one letter or digit and then something else (`q&a`, `R&D`), before a digit, or before any other character begins none. Whether two or more letters and digits after `&` begin a name only the table can tell, which this publisher does not carry: such an id is refused, and the refusal says to write `&` as `&amp;`. Called by {@link isTagReadExactly}. @example isIdReadExactly('qa&#45;form') // => true; isIdReadExactly('q&a') // => true; isIdReadExactly('qa&#45form') // => false; isIdReadExactly('a&lowbar;b') // => false */
const isIdReadExactly = id => !/&(?:#[0-9]|#[xX][0-9a-fA-F]|[A-Za-z][A-Za-z0-9])/.test(id.replace(CHARACTER_REFERENCE, ''));
/** Whether a start tag that {@link READ_EXACTLY} matched carries what the publisher reads as a browser does: each attribute once (a browser keeps the first of two and drops the other) and an id read exactly. Called by {@link unreadMarkupOf}. @example isTagReadExactly('<h2 id="a" id="qa-form">') // => false */
const isTagReadExactly = tag => {
  const attributes = attributesOf(tag), names = attributes.map(([name]) => name);
  return new Set(names).size === names.length && attributes.every(([name, value]) => name !== 'id' || isIdReadExactly(value));
};
/** How many characters the publisher reads exactly as a browser does at one `<` of authored HTML; 0 when it cannot. Called by {@link unreadMarkupOf}. @example readLengthAt('a <b> c', 2) // => 3; readLengthAt('a <? c', 2) // => 0 */
const readLengthAt = (html, index) => {
  READ_EXACTLY.lastIndex = index;
  const read = READ_EXACTLY.exec(html);
  // The first group is a start tag; a comment, an end tag and a `<` of the text need no second look.
  return read && (read[1] === undefined || isTagReadExactly(read[1])) ? read[0].length : 0;
};
/** Finds the first place of authored HTML that the publisher cannot read exactly as a browser does, so the page renderer can refuse the page instead of reading tags and ids there that a browser reads differently. Every `<` is looked at once; what a tag or a comment holds is passed over with it. @returns The first {@link LIMITS}.markupExcerpt characters of that place with its white space as single spaces; undefined when every `<` is read exactly. @example unreadMarkupOf('<p>1 < 2</p><? <h2 id="a">') // => '<? <h2 id="a">' */
export const unreadMarkupOf = html => {
  for (let index = html.indexOf('<'); index !== -1;) {
    const length = readLengthAt(html, index);
    if (length === 0) return html.slice(index, index + LIMITS.markupExcerpt).replace(/[\t\n\f\r ]+/g, ' ');
    index = html.indexOf('<', index + length);
  }
  return undefined;
};
/** A set of element names, written as one text. @example namesOf('td th').has('th') // => true */
const namesOf = text => new Set(text.split(' '));
/** Elements that open nothing; `image` is among them because a browser reads it as `img`. */
const VOID_ELEMENTS = namesOf('area base basefont bgsound br col embed hr image img input keygen link meta param source track wbr');
/** Elements whose end tag an author may leave out: a browser closes them by itself, at the next one or at the end of what holds them. No other element is ever closed for the author. */
const CLOSED_BY_THEMSELVES = namesOf('dd dt li optgroup option p rb rp rt rtc');
/** Those of them that every end tag closes; the others (a paragraph, a list item, a term, a detail) only the end tag of a block or of a table part does. */
const CLOSED_BY_EVERY_END_TAG = namesOf('optgroup option rb rp rt rtc');
const NO_NAMES = new Set();
/** Start tags at which a browser closes an open paragraph. */
const ENDS_A_PARAGRAPH = namesOf('address article aside blockquote center details dialog dir div dl fieldset figcaption figure footer header hgroup main menu nav ol p search section summary ul h1 h2 h3 h4 h5 h6 pre listing form li dd dt table hr');
const PARAGRAPH = namesOf('p');
/** Start tags at which a browser closes an option on top of the open elements. */
const CLOSES_AN_OPTION = namesOf('option optgroup');
const OPTION = namesOf('option');
/** How an element of mathematics is written among the open elements: with this before its name, which no tag name holds. An element a page names `mi` outside mathematics is an HTML element and not one of these. */
const MATHML = 'math ';
/** The elements of mathematics whose content a browser reads as HTML again. */
const MATH_TEXT = new Set(['mi', 'mo', 'mn', 'ms', 'mtext'].map(name => MATHML + name));
/** The HTML start tags at which a browser closes the mathematics they are written in, outside its text elements. */
const ENDS_MATH = namesOf('b big blockquote body br center code dd div dl dt em embed font h1 h2 h3 h4 h5 h6 head hr i img li listing menu meta nobr ol p pre ruby s small span strong strike sub sup table tt u ul var');
/** Elements beyond which a browser looks for no open element of a name, and the same with `button` for an open paragraph. */
const SCOPE_BOUNDARY = new Set([...namesOf('applet caption marquee table td th'), ...MATH_TEXT]);
const PARAGRAPH_BOUNDARY = new Set([...SCOPE_BOUNDARY, 'button']);
/** Elements at which a browser stops looking for the open list item, term or detail that a new one closes: the standard's special elements other than `address`, `div` and `p`. */
const ITEM_BOUNDARY = new Set([...namesOf('applet aside blockquote button caption center colgroup dd details dir dl dt fieldset figcaption figure footer h1 h2 h3 h4 h5 h6 header hgroup li listing marquee menu nav ol pre search section summary table tbody td tfoot th thead tr ul'), ...MATH_TEXT]);
/** Elements a browser does not open inside an open one of their own kind, each with the elements beyond which it does not look for the open one. */
const NOT_INSIDE_ITSELF = new Map([['button', SCOPE_BOUNDARY], ['nobr', SCOPE_BOUNDARY], ['a', namesOf('applet caption marquee td th')]]);
const HEADINGS = namesOf('h1 h2 h3 h4 h5 h6');
/** Which open item a new list item, term or detail closes. A `Map`, like the tables below: a page may name an element `constructor`. */
const ITEM_KINDS = new Map([['li', namesOf('li')], ['dd', namesOf('dd dt')], ['dt', namesOf('dd dt')]]);
/** The part of a ruby that stays open when a new part closes the elements on top of it: an `rt` and an `rp` stay inside an open `rtc`. */
const RUBY_PART_STAYS_IN = new Map([['rb', undefined], ['rtc', undefined], ['rp', 'rtc'], ['rt', 'rtc']]);
const TABLE_PARTS = namesOf('caption colgroup tbody thead tfoot tr td th');
const TABLE_STRUCTURE = namesOf('table caption colgroup tbody thead tfoot tr td th');
/** The parts of a table between which a `table` start tag closes the open table by force. */
const BETWEEN_TABLE_PARTS = namesOf('table colgroup tbody thead tfoot tr');
/** The parts a table part's start tag closes by itself when they stand on top of the open elements, beside the elements that close by themselves. */
const PARTS_CLOSED_BY_START = new Map(
  Object.entries({ col: 'td th tr tbody thead tfoot caption', td: 'td th caption colgroup', th: 'td th caption colgroup', tr: 'td th tr caption colgroup', tbody: [...TABLE_PARTS].join(' '), thead: [...TABLE_PARTS].join(' '), tfoot: [...TABLE_PARTS].join(' '), caption: [...TABLE_PARTS].join(' '), colgroup: [...TABLE_PARTS].join(' ') }).map(([name, parts]) => [name, new Set([...CLOSED_BY_THEMSELVES, ...namesOf(parts)])]),
);
/** What the end tag of a block or of a table part closes by itself before its own element: the elements that close by themselves, and for a table, a row and a table's head, body and foot the parts inside them. */
const CLOSED_BY_END_TAG = new Map([
  ...'address applet aside blockquote button center details dialog dir div dl fieldset figcaption figure footer header hgroup listing marquee menu nav ol pre search section summary ul li dd dt p h1 h2 h3 h4 h5 h6 td th caption'.split(' ').map(name => [name, CLOSED_BY_THEMSELVES]),
  ...Object.entries({ table: [...TABLE_PARTS].join(' '), tr: 'td th', tbody: 'td th tr', thead: 'td th tr', tfoot: 'td th tr' }).map(([name, parts]) => [name, new Set([...CLOSED_BY_THEMSELVES, ...namesOf(parts)])]),
]);
/** The name of an open element as a refusal shows it. @example shown('math mrow') // => 'mrow' */
const shown = entry => entry.replace(MATHML, '');
/** What a page's content does that is not balanced, as the clause the refusal ends with: an element still open at the end of the content, at a start tag where a browser closes it by force, or at the end tag of an element opened before it; an end tag of an element the content did not open; and a tag a browser does not keep where it is written. */
const WHAT_TO_DO = "close every element inside the page's content, the last opened first.";
const neverCloses = entry => `opens <${shown(entry)}> and never closes it; ${WHAT_TO_DO}`;
const leftOpenAtStartTag = (entry, startName) => `opens <${shown(entry)}> and does not close it before <${startName}>, where a browser closes it; ${WHAT_TO_DO}`;
const leftOpenAtEndTag = (entry, endName) => `opens <${shown(entry)}> and does not close it before </${endName}>; ${WHAT_TO_DO}`;
const closesUnopened = name => `has </${name}> without a <${name}> it opens; ${WHAT_TO_DO}`;
const outsideATable = name => `has <${name}> outside a table; write a table's parts inside a <table>.`;
const insideMathMarkup = name => `has <${name}> inside <math> outside its text; inside mathematics write HTML elements only in <mi>, <mo>, <mn>, <ms> or <mtext>.`;
/** Takes the elements of `names` off the top of the open elements, down to one named `except`. Called for a start tag, an end tag and the end of the content. @example closeOnTop(open = ['ul', 'li', 'p'], CLOSED_BY_THEMSELVES) // leaves ['ul'] */
const closeOnTop = (open, names, except) => {
  while (open.length && open.at(-1) !== except && names.has(open.at(-1))) open.pop();
};
/** Closes the nearest open element of `kinds` as a browser does at a start tag: it looks down the open elements, stops at a boundary, and closes that element with everything above it. Only elements that close by themselves may stand above. @returns The name of another one, which a browser would close by force, or undefined. @example closeNearest(['ul', 'li', 'div'], new Set(['li']), ITEM_BOUNDARY) // => 'div' */
const closeNearest = (open, kinds, boundary) => {
  const nearest = open.findLastIndex(name => kinds.has(name) || boundary.has(name));
  if (!kinds.has(open[nearest])) return undefined;
  const inTheWay = open.slice(nearest + 1).find(name => !CLOSED_BY_THEMSELVES.has(name));
  if (inTheWay === undefined) open.length = nearest;
  return inTheWay;
};
/** Whether an element of a name is open with no boundary above it. @example isOpenWithin(['button', 'td'], 'button', SCOPE_BOUNDARY) // => false */
const isOpenWithin = (open, name, boundary) => open[open.findLastIndex(candidate => candidate === name || boundary.has(candidate))] === name;
/** What the start tag of an option or of a part of a ruby closes by itself, where nothing can be in the way: an option on top of the open elements, and inside a ruby the elements that close by themselves on top of them. */
const closeOptionOrRubyParts = (open, name) => {
  if (CLOSES_AN_OPTION.has(name)) closeOnTop(open, OPTION);
  if (RUBY_PART_STAYS_IN.has(name) && isOpenWithin(open, 'ruby', SCOPE_BOUNDARY)) closeOnTop(open, CLOSED_BY_THEMSELVES, RUBY_PART_STAYS_IN.get(name));
};
const itemKindsClosedBy = name => ITEM_KINDS.get(name) ?? NO_NAMES;
/** What a start tag closes by itself among list items and paragraphs. @returns The clause for an element in the way, or undefined. */
const closedItemOrParagraph = (open, name) => {
  const itemInTheWay = closeNearest(open, itemKindsClosedBy(name), ITEM_BOUNDARY);
  const inTheWay = itemInTheWay ?? closeNearest(open, ENDS_A_PARAGRAPH.has(name) ? PARAGRAPH : NO_NAMES, PARAGRAPH_BOUNDARY);
  return inTheWay === undefined ? undefined : leftOpenAtStartTag(inTheWay, name);
};
/** What a table part's start tag does: outside a table a browser drops it, so it is refused; inside one it closes the parts before it, and whatever else stands open above the nearest part a browser would close by force. @returns The clause, or undefined. */
const closedTableParts = (open, name) => {
  const closes = PARTS_CLOSED_BY_START.get(name);
  if (closes === undefined) return undefined;
  const context = open.findLastIndex(candidate => TABLE_STRUCTURE.has(candidate));
  if (context === -1) return outsideATable(name);
  const inTheWay = open.slice(context + 1).find(candidate => !CLOSED_BY_THEMSELVES.has(candidate));
  if (inTheWay !== undefined) return leftOpenAtStartTag(inTheWay, name);
  open.length = context + 1;
  return void closeOnTop(open, closes);
};
/** The start tags at which a browser closes by force an element that an author must close: a `table` between the parts of an open table; a button, a link or a `nobr` inside an open one of its own kind; and a heading directly inside a heading. @returns The clause, or undefined. */
const tableClosedByForce = (open, name) => (name === 'table' && BETWEEN_TABLE_PARTS.has(open.findLast(candidate => TABLE_STRUCTURE.has(candidate))) ? leftOpenAtStartTag('table', 'table') : undefined);
const ownKindClosedByForce = (open, name) => (NOT_INSIDE_ITSELF.has(name) && isOpenWithin(open, name, NOT_INSIDE_ITSELF.get(name)) ? leftOpenAtStartTag(name, name) : undefined);
const headingClosedByForce = (open, name) => (HEADINGS.has(name) && HEADINGS.has(open.at(-1)) ? leftOpenAtStartTag(open.at(-1), name) : undefined);
const closedByForce = (open, name) => tableClosedByForce(open, name) ?? ownKindClosedByForce(open, name) ?? headingClosedByForce(open, name);
/** Everything an HTML start tag closes before its own element opens. @returns The clause when the content is not balanced there, or undefined. */
const closedByStartTag = (open, name) => {
  closeOptionOrRubyParts(open, name);
  return closedItemOrParagraph(open, name) ?? closedTableParts(open, name) ?? closedByForce(open, name);
};
/** Whether an open element is one of mathematics. */
const isMathML = entry => entry?.startsWith(MATHML) === true;
/** Whether a browser reads the next start tag as markup of mathematics and not as HTML: the innermost open element is one of mathematics other than its text elements. */
const readsMathMarkup = open => isMathML(open.at(-1)) && !MATH_TEXT.has(open.at(-1));
/** Opens the element of a start tag in the markup of mathematics, where nothing closes by itself and a tag closed at once with a slash opens nothing. An HTML tag at which a browser would close the mathematics is refused. @returns The clause, or undefined. */
const openInMath = (open, name, isClosedAtOnce) => {
  if (ENDS_MATH.has(name)) return insideMathMarkup(name);
  if (!isClosedAtOnce) open.push(MATHML + name);
  return undefined;
};
/** Whether an HTML start tag opens nothing: a void element (the slash means nothing in HTML), and mathematics closed at once with a slash. */
const opensNothing = (name, isClosedAtOnce) => VOID_ELEMENTS.has(name) || (name === 'math' && isClosedAtOnce);
/** Opens the element of an HTML start tag, after what the tag closes by itself. @returns The clause when the content is not balanced there, or undefined. */
const openInHtml = (open, name, isClosedAtOnce) => {
  const clause = closedByStartTag(open, name);
  if (clause === undefined && !opensNothing(name, isClosedAtOnce)) open.push(name === 'math' ? MATHML + name : name);
  return clause;
};
/** The elements an end tag closes by itself before its own: none where the innermost open element is one of mathematics or the end tag's own HTML element is not open. */
const closedByEndTag = (open, name) => (isMathML(open.at(-1)) || !open.includes(name) ? NO_NAMES : CLOSED_BY_END_TAG.get(name) ?? CLOSED_BY_EVERY_END_TAG);
/** Whether the content opened an element of a name and has not closed it, in HTML or in mathematics. */
const isOpen = (open, name) => open.includes(name) || open.includes(MATHML + name);
/** Closes the element of an end tag, after the elements the end tag closes by itself. @returns The clause when the content is not balanced there (another element is still open above it, or the content never opened it), or undefined. */
const closeElement = (open, name) => {
  // An end tag closes an element of mathematics where one is the innermost open element.
  const entry = isMathML(open.at(-1)) ? MATHML + name : name;
  closeOnTop(open, closedByEndTag(open, name), entry);
  if (open.at(-1) === entry) return void open.pop();
  return isOpen(open, name) ? leftOpenAtEndTag(open.at(-1), name) : closesUnopened(name);
};
/** The name of a tag {@link READ_EXACTLY} matched, as a browser reads it. @example nameOf('</TD >') // => 'td' */
const nameOf = tag => /^<\/?([A-Za-z0-9:._-]+)/.exec(tag)[1].toLowerCase();
/** What one match of {@link READ_EXACTLY} does to the open elements: a start tag opens, an end tag closes, a comment and a `<` of the text do nothing. @returns The clause when the content is not balanced there, or undefined. */
const clauseAt = (open, [whole, startTag, slash]) => {
  if (startTag !== undefined) return (readsMathMarkup(open) ? openInMath : openInHtml)(open, nameOf(startTag), slash === '/');
  return whole.startsWith('</') ? closeElement(open, nameOf(whole)) : undefined;
};
/** What {@link READ_EXACTLY} reads at a `<` of content that {@link unreadMarkupOf} let through. In other content a `<` it does not read counts as a `<` of the text. */
const readAt = (html, index) => {
  READ_EXACTLY.lastIndex = index;
  return READ_EXACTLY.exec(html) ?? ['<'];
};
/** Says where a page's content is not balanced. Content is balanced when every element it opens is closed in it, the last opened first, with the end tags an author may leave out (a paragraph, a list item, a term or a detail of a description list, an option, a part of a ruby, and a table's caption, column group, head, body, foot, row and cell), and no end tag closes what the content did not open. What is not balanced reaches beyond the article in a browser: a table left open takes the field and the button out of the reader's question form and the rail into the article, an end tag too many closes the reader's own layout, and an inline element left open is opened again around everything that follows. It is a stack of open elements over the tags {@link READ_EXACTLY} reads, not a tree builder: only the elements whose end tag may be left out are closed for the author, where a browser closes them, and what a browser would close by force is refused. Called by the page renderer after {@link unreadMarkupOf} let the content through. @returns The clause the refusal ends with, or undefined for balanced content. @example unbalancedClauseOf('<table><tr><td>cell</td></tr>') // => 'opens <table> and never closes it; close every element inside the page\'s content, the last opened first.' */
export const unbalancedClauseOf = html => {
  const open = [];
  for (let index = html.indexOf('<'); index !== -1;) {
    const read = readAt(html, index);
    const clause = clauseAt(open, read);
    if (clause !== undefined) return clause;
    index = html.indexOf('<', index + read[0].length);
  }
  closeOnTop(open, CLOSED_BY_THEMSELVES);
  return open.length ? neverCloses(open.at(-1)) : undefined;
};
/** The elements whose text stands as it is typed, where a backtick means a backtick. Read by {@link withInlineCode}. */
const LITERAL_TEXT = namesOf('code kbd pre samp');
/** Code as Markdown writes it: one backtick on each side, with no space inside them. The first one does not follow a letter, a digit or a backslash, as in the tagged template sql`…`, and neither touches another backtick. A lone backtick, or two that a sentence speaks about, are none. Read by {@link withInlineCode} and {@link withoutCodeMarks}. */
const CODE_SPAN = /(?<![\w\\`])`(?![\s`])([^`]*[^\s`])`(?!`)/g;
/**
 * Writes the code that an article marks with Markdown's backticks as `<code>`, as an author means it.
 * Why: a chat writes Markdown out of habit, and a page showed 213 pairs of backticks to its reader; a refusal would cost the chat a try for what has one meaning. Text inside {@link LITERAL_TEXT} and a backtick written as `&#96;` stay.
 * Called by `renderWikiPages` for each page's content; the agent's own record keeps what it wrote.
 * @param html - Content that {@link unreadMarkupOf} and {@link unbalancedClauseOf} let through.
 * @returns The content, its tags unchanged.
 * @example withInlineCode('<p>Call `save()`.</p><pre>`raw`</pre>') // => '<p>Call <code>save()</code>.</p><pre>`raw`</pre>'
 */
export const withInlineCode = html => {
  let written = '', textStart = 0, literalDepth = 0;
  const textBefore = end => { const text = html.slice(textStart, end); return literalDepth ? text : text.replace(CODE_SPAN, '<code>$1</code>'); };
  for (let index = html.indexOf('<'), length; index !== -1; index = html.indexOf('<', index + length)) {
    const [markup, startTag] = readAt(html, index);
    ({ length } = markup);
    // A `<` of the text ends no text: `a < b` is one piece of code.
    if (markup === '<') continue;
    written += textBefore(index) + markup; textStart = index + length;
    if (!markup.startsWith('<!') && LITERAL_TEXT.has(nameOf(markup))) literalDepth += startTag === undefined ? -1 : 1;
  }
  return written + textBefore(html.length);
};
/** Takes Markdown's backticks around code out of a text that shows no markup: a title, an entry of an outline or the words in a drawing. Called by `renderWikiPages` and {@link withPlainLabels}. @example withoutCodeMarks('How `save` ends') // => 'How save ends' */
export const withoutCodeMarks = text => text.replace(CODE_SPAN, '$1');
/** The schemes an address in a page's content may name for any place: the web's and mail's. Any other (`javascript:`, `data:`, `file:` …) is refused by {@link scriptingClauseOf}, except Codebook's own editor addresses ({@link CODEBOOK_ADDRESS_STARTS}). */
const ADDRESS_SCHEMES = new Set(['http', 'https', 'mailto']);
/** How Codebook's own addresses start in the four editors, which the reader binds to the editor that serves the page: an address of the editors' schemes is accepted only under Codebook's authority, never another extension's URI handler or the editor's file handler (`vscode://file/…`). */
const CODEBOOK_ADDRESS_STARTS = ['vscode://laststance.codebook/', 'cursor://laststance.codebook/', 'devin://laststance.codebook/', 'antigravity-ide://laststance.codebook/'];
/** Lowers ASCII capitals without folding non-ASCII letters such as U+212A (Kelvin sign) into ASCII, matching browsers' URL scheme and opaque-host parsing. @example wikiAsciiLowerCase('ANTIGRAVITY-IDE') // => 'antigravity-ide' */
export const wikiAsciiLowerCase = text => text.replace(/[A-Z]+/g, part => part.toLowerCase());
/** Whether an address, as {@link isAcceptedAddress} reads it, is one of Codebook's own ({@link CODEBOOK_ADDRESS_STARTS}); the scheme and the authority compare without ASCII case, as a browser compares them. Called by {@link isAcceptedAddress}. @example isCodebookAddress('cursor://laststance.codebook/source?path=a.ts') // => true; isCodebookAddress('vscode://file/etc/hosts') // => false */
const isCodebookAddress = read => {
  const lowered = wikiAsciiLowerCase(read);
  return CODEBOOK_ADDRESS_STARTS.some(start => lowered.startsWith(start));
};
/** The attributes whose value a browser follows, loads or submits to as an address, SVG's `xlink:href` among them; `srcset` holds a list of them, and `cite` names the source of a quote. */
const ADDRESS_ATTRIBUTES = new Set(['href', 'src', 'action', 'formaction', 'xlink:href', 'srcset', 'cite']);
/** The attributes a page's content may give its elements: those an article needs, as the 46 pages real chats wrote on the development host show (they use id, href and data-codebook-diagram alone), with the ones of tables, lists, quotes, times, open details and accessibility (`aria-*`); `src` is allowed on an image alone ({@link isAllowedAttribute}). Every other attribute (`style`, `poster`, `background`, `ping`, `srcset`, `target` …) may carry an address or a script of its own and is refused. */
const CONTENT_ATTRIBUTES = new Set(['id', 'class', 'href', 'alt', 'title', 'width', 'height', 'colspan', 'rowspan', 'scope', 'headers', 'lang', 'dir', 'role', 'open', 'start', 'reversed', 'datetime', 'cite', 'data-codebook-diagram', 'data-codebook-explainer']);
/** The attributes {@link CONTENT_ATTRIBUTES} allows, as the refusal of another one names them. */
const CONTENT_ATTRIBUTE_LIST = 'id, class, href, alt, title, width, height, colspan, rowspan, scope, headers, lang, dir, role, aria-*, open, start, reversed, datetime, cite, data-codebook-diagram and data-codebook-explainer, and src on an image';
/** Whether a page's content may give an element an attribute: one of {@link CONTENT_ATTRIBUTES}, an `aria-` attribute, or `src` on an image (`<img>`, or `<image>`, which a browser reads as `<img>`). Called by {@link allowlistClauseOf}. @example isAllowedAttribute('img', 'src') // => true; isAllowedAttribute('p', 'style') // => false */
const isAllowedAttribute = (tag, name) => CONTENT_ATTRIBUTES.has(name) || name.startsWith('aria-') || (name === 'src' && ['img', 'image'].includes(tag));
/** The clause a refusal of an attribute an article does not need ends with ({@link isAllowedAttribute}); called by {@link tagScriptingClauseOf}. @returns The clause, or undefined for an attribute a page may carry. @example allowlistClauseOf('p', ['style', 'color:red']) // => 'must give its elements only the attributes an article needs (…): its <p> holds style.' */
const allowlistClauseOf = (tag, [name]) => isAllowedAttribute(tag, name) ? undefined : `must give its elements only the attributes an article needs (${CONTENT_ATTRIBUTE_LIST}): its <${tag}> holds ${name}.`;
/** The first clause `clauseOf` gives an attribute of a tag, in the order the tag writes them; called by {@link tagScriptingClauseOf}. @example firstClauseOf([['style', '']], ([name]) => name) // => 'style' */
const firstClauseOf = (attributes, clauseOf) => {
  for (const attribute of attributes) {
    const clause = clauseOf(attribute);
    if (clause !== undefined) return clause;
  }
  return undefined;
};
/** What no address may hold, whatever it names: a number reference after the publisher read the ones it reads (`&#58` without its semicolon, which a browser reads as a colon wherever it stands), or two slashes or backslashes in any mix at its start (`//host/x`, `\\\\host\\share\\x`, `/\\host/x`), which a page opened from disk on Windows reads as a network path (`file://host/…`): an image there fetches it over SMB without a click and may send the learner's NTLM credentials. Called by {@link isAcceptedAddress}. */
const REFUSED_IN_ANY_ADDRESS = /&#|^[/\\]{2}/;
/** Whether {@link attributeScriptingClauseOf} accepts one address, its character references read by {@link attributeText}, as a browser reads it: without the spaces and control characters at its ends and without any tab or line break in it. Without a colon before its first slash, question mark or number sign it is a relative path or a fragment, unless a reference this publisher does not read stands there, which a browser may read as a colon or a tab: a named one with its semicolon (`&colon;`, `&Tab;`). A number without its semicolon (`&#58`) a browser reads too, wherever it stands, and its `#` would end the part the colon is looked for in, so an address that holds `&#` after its references were read is refused. A name without a semicolon a browser reads only from its short table of old names, none of which is a colon, a letter or a space, so `a&b.html` is a path. @example isAcceptedAddress('pages/flow.html#start') // => true; isAcceptedAddress('a&b.html') // => true; isAcceptedAddress('java\tscript:run()') // => false; isAcceptedAddress('javascript&colon;run()') // => false; isAcceptedAddress('javascript&#58run()') // => false; isAcceptedAddress('\\\\host\\share\\x.png') // => false */
const isAcceptedAddress = address => {
  const read = withoutAddressEdgeControls(address).replace(/[\t\n\r]/g, '');
  const [head] = read.split(/[/?#]/), schemeEnd = head.indexOf(':');
  if (REFUSED_IN_ANY_ADDRESS.test(read)) return false;
  return schemeEnd === -1 ? !/&[A-Za-z][A-Za-z0-9]*;/.test(head) : ADDRESS_SCHEMES.has(wikiAsciiLowerCase(head.slice(0, schemeEnd))) || isCodebookAddress(read);
};
/** Trims only the C0 controls and ASCII space at an address's ends for {@link isAcceptedAddress} and {@link browserAddressText}, without rescanning an internal run. @example withoutAddressEdgeControls(' x  y ') // => 'x  y' */
export const withoutAddressEdgeControls = address => {
  let start = 0, end = address.length;
  // The URL parser removes these characters only at the edges.
  while (start < end && /[\x00-\x20]/.test(address[start])) start++;
  while (end > start && /[\x00-\x20]/.test(address[end - 1])) end--;
  return address.slice(start, end);
};
/** The addresses one attribute value holds: for `srcset` the address of each candidate, split at every comma, so a comma inside an address can only add a refusal; the whole value otherwise. Called by {@link attributeScriptingClauseOf}. @example addressesOf('srcset', 'small.png 1x, large.png 2x') // => ['small.png', 'large.png'] */
const addressesOf = (name, text) => name === 'srcset' ? text.split(',').map(candidate => candidate.trim().split(/[\t\n\f\r ]/)[0]) : [text];
/** The named references a browser reads in an attribute value whose character is ASCII, with their semicolon; every other name it knows stands for a character outside ASCII, which can be no letter, digit, colon, slash or white space of an address, so such a reference is left as written, which judges alike. The reader decodes a value with `decodeHTMLAttribute` of the `entities` package (`browserAttributeText.ts`), by the HTML standard's whole table; this skill keeps to Node's built-ins, so it holds the part of that table an address can need. The two read every reference whose character is ASCII alike, and ASCII is all an address, a scheme or a keyword can hold: the standard's 2,125 names hold 46 that stand for ASCII characters, these, and a number below 128 names the same character in both. They part only outside ASCII: a number of the C1 range is its Windows-1252 character for the reader and the replacement character here. */
const ASCII_NAMED_REFERENCES = { 'Tab;': '\t', 'NewLine;': '\n', 'excl;': '!', 'quot;': '"', 'QUOT;': '"', 'num;': '#', 'dollar;': '$', 'percnt;': '%', 'amp;': '&', 'AMP;': '&', 'apos;': "'", 'lpar;': '(', 'rpar;': ')', 'ast;': '*', 'midast;': '*', 'plus;': '+', 'comma;': ',', 'period;': '.', 'sol;': '/', 'colon;': ':', 'semi;': ';', 'lt;': '<', 'LT;': '<', 'equals;': '=', 'gt;': '>', 'GT;': '>', 'quest;': '?', 'commat;': '@', 'lsqb;': '[', 'lbrack;': '[', 'bsol;': '\\', 'rsqb;': ']', 'rbrack;': ']', 'Hat;': '^', 'lowbar;': '_', 'UnderBar;': '_', 'grave;': '`', 'DiacriticalGrave;': '`', 'lcub;': '{', 'lbrace;': '{', 'verbar;': '|', 'vert;': '|', 'VerticalLine;': '|', 'rcub;': '}', 'rbrace;': '}', 'fjlig;': 'fj' };
/** The names with an ASCII character that a browser reads without their semicolon too, longest first, and their characters. */
const LEGACY_ASCII_NAMES = [['QUOT', '"'], ['quot', '"'], ['AMP', '&'], ['amp', '&'], ['LT', '<'], ['lt', '<'], ['GT', '>'], ['gt', '>']];
/** A character reference in an attribute value as a browser's tokenizer finds it: a number with or without its semicolon, or a run of letters and digits after `&` with its semicolon if one follows. */
const BROWSER_REFERENCE = /&(?:#([xX][0-9a-fA-F]+|[0-9]+);?|([A-Za-z][A-Za-z0-9]*;?))/g;
/** Whether a code point lies in a range a browser does not name by a number: the surrogates, and the C1 range, which it maps to characters outside ASCII. Called by {@link isNamedCodePoint}. @example isSurrogateOrC1(0x85) // => true */
const isSurrogateOrC1 = codePoint => (codePoint >= 0xd800 && codePoint <= 0xdfff) || (codePoint >= 0x80 && codePoint <= 0x9f);
/** Whether a browser names a character by this number: one above 0, up to the last code point, and no surrogate or C1 character. Called by {@link browserNumber}. @example isNamedCodePoint(0x2f) // => true */
const isNamedCodePoint = codePoint => codePoint > 0 && codePoint <= 0x10ffff && !isSurrogateOrC1(codePoint);
/** The number a numeric reference writes, decimal or after `x` hexadecimal; one of more than eight significant digits lies past the last code point in either base. Called by {@link browserNumber}. @example codePointOf('x2f') // => 47 */
const codePointOf = digits => {
  const isHexadecimal = /^[xX]/.test(digits), significant = digits.replace(/^[xX]?0*/, '');
  return significant.length > 8 ? Infinity : Number.parseInt(significant || '0', isHexadecimal ? 16 : 10);
};
/** The character a number names as a browser reads it; the replacement character for a number it names no character by ({@link isNamedCodePoint}). Called by {@link browserText}. @example browserNumber('x2f') // => '/' */
const browserNumber = digits => {
  const codePoint = codePointOf(digits);
  return isNamedCodePoint(codePoint) ? String.fromCodePoint(codePoint) : '\uFFFD';
};
/** The character after a name at the start of a run of letters and digits: the run's next one, or the character after the run. Called by {@link legacyCharacters}. @example nextAfterName('ampx', 'amp', ';') // => 'x' */
const nextAfterName = (run, name, next) => run.length > name.length ? run[name.length] : next;
/** The characters of a name of {@link LEGACY_ASCII_NAMES} that starts a run without its semicolon, as a browser reads it in an attribute value: not before `=`, a letter or a digit. Called by {@link browserName}. @example legacyCharacters('amp', '/') // => '&'; legacyCharacters('ampx', ';') // => undefined */
const legacyCharacters = (run, next) => {
  const legacy = LEGACY_ASCII_NAMES.find(([name]) => run.startsWith(name));
  if (legacy === undefined) return undefined;
  return /[=A-Za-z0-9]/.test(nextAfterName(run, legacy[0], next) ?? '') ? undefined : legacy[1] + run.slice(legacy[0].length);
};
/** The characters of a named reference as a browser reads it in an attribute value: one of {@link ASCII_NAMED_REFERENCES}, or a name a browser reads without its semicolon ({@link legacyCharacters}); `undefined` to leave it as written. Called by {@link browserText}. @example browserName('sol;', 'h') // => '/' */
const browserName = (run, next) => Object.hasOwn(ASCII_NAMED_REFERENCES, run) ? ASCII_NAMED_REFERENCES[run] : legacyCharacters(run, next);
/** Reads an attribute value as a browser's tokenizer reads it ({@link browserNumber}, {@link browserName}), a raw NUL as the replacement character, where {@link attributeText} reads only the references the publisher writes: `/&sol;host/x` is `//host/x` for a browser. Called by {@link addressClauseOf}. @example browserText('/&sol;host/x') // => '//host/x' */
export const browserText = written => written.replace(/\0/g, '\uFFFD').replace(BROWSER_REFERENCE, (reference, digits, run, offset) => digits === undefined ? browserName(run, written[offset + reference.length]) ?? reference : browserNumber(digits));
/** Whether a numeric reference falls in the C1 range (0x80–0x9F), which browsers decode via Windows-1252 while {@link browserText} maps to U+FFFD. */
const isC1NumericReference = digits => {
  const codePoint = codePointOf(digits);
  return codePoint >= 0x80 && codePoint <= 0x9f;
};
/** The 98 non-ASCII HTML5 legacy named character references browsers decode in attribute values without a semicolon (unless followed by `=`, a letter or a digit); the 8 ASCII ones live in {@link LEGACY_ASCII_NAMES}. */
const LEGACY_NON_ASCII_NAMES = new Set(['AElig', 'Aacute', 'Acirc', 'Agrave', 'Aring', 'Atilde', 'Auml', 'COPY', 'Ccedil', 'ETH', 'Eacute', 'Ecirc', 'Egrave', 'Euml', 'Iacute', 'Icirc', 'Igrave', 'Iuml', 'Ntilde', 'Oacute', 'Ocirc', 'Ograve', 'Oslash', 'Otilde', 'Ouml', 'REG', 'THORN', 'Uacute', 'Ucirc', 'Ugrave', 'Uuml', 'Yacute', 'aacute', 'acirc', 'acute', 'aelig', 'agrave', 'aring', 'atilde', 'auml', 'brvbar', 'ccedil', 'cedil', 'cent', 'copy', 'curren', 'deg', 'divide', 'eacute', 'ecirc', 'egrave', 'eth', 'euml', 'frac12', 'frac14', 'frac34', 'iacute', 'icirc', 'iexcl', 'igrave', 'iquest', 'iuml', 'laquo', 'macr', 'micro', 'middot', 'nbsp', 'not', 'ntilde', 'oacute', 'ocirc', 'ograve', 'ordf', 'ordm', 'oslash', 'otilde', 'ouml', 'para', 'plusmn', 'pound', 'raquo', 'reg', 'sect', 'shy', 'sup1', 'sup2', 'sup3', 'szlig', 'thorn', 'times', 'uacute', 'ucirc', 'ugrave', 'uml', 'uuml', 'yacute', 'yen', 'yuml']);
/** Whether a named reference is undecoded by {@link browserName} and could still be decoded by an HTML5 browser (`&eacute;`, `&nbsp;`, or a semicolon-less legacy name such as `&copy/`), without rejecting literal trailing query flags such as `&debug`. */
const isUnreadNamedReference = (run, next) =>
  browserName(run, next) === undefined &&
  (run.endsWith(';') || (LEGACY_NON_ASCII_NAMES.has(run) && !/[=A-Za-z0-9]/.test(next)));
/** Whether one {@link BROWSER_REFERENCE} match can decode differently in an HTML5 browser than in {@link browserText}. */
const isUnreadReferenceMatch = (written, match) => {
  const [reference, digits, run] = match;
  return digits !== undefined
    ? isC1NumericReference(digits)
    : isUnreadNamedReference(run, written[match.index + reference.length] ?? '');
};
/** Whether an attribute value holds an HTML5 character reference that {@link browserText} leaves undecoded or maps differently from a browser (non-ASCII named entity or C1 numeric reference). Called by `render-wiki.mjs` `requireNoCredentialLinks`. */
export const hasUnreadBrowserReference = written =>
  [...written.matchAll(BROWSER_REFERENCE)].some(match => isUnreadReferenceMatch(written, match));

/** The clause a refusal of an address attribute ends with when one of its addresses names another scheme than {@link ADDRESS_SCHEMES}, is no Codebook address ({@link CODEBOOK_ADDRESS_STARTS}) or is a network path, read as the publisher reads it ({@link attributeText}) or as a browser does ({@link browserText}); called by {@link attributeScriptingClauseOf}. @returns The clause, or undefined for an attribute that is no address or leads nowhere else. @example addressClauseOf('a', 'href', 'javascript:run()') // => 'must link only to … its <a> holds href="javascript:run()".' */
const addressClauseOf = (tag, name, written) => ADDRESS_ATTRIBUTES.has(name) && [attributeText(written), browserText(written)].some(text => !addressesOf(name, text).every(isAcceptedAddress))
  ? `must link only to a relative path, a #fragment, an http, https or mailto address, or Codebook’s own vscode://laststance.codebook/, cursor://laststance.codebook/, devin://laststance.codebook/ or antigravity-ide://laststance.codebook/ address: its <${tag}> holds ${name}="${written.slice(0, LIMITS.markupExcerpt).replace(/[\t\n\f\r ]+/g, ' ')}".`
  : undefined;
/** The clause a refusal of one attribute of a start tag ends with: an event attribute, or an address of another scheme ({@link addressClauseOf}); called by {@link tagScriptingClauseOf}. @returns The clause, or undefined for an attribute that runs no script and leads nowhere else. @example attributeScriptingClauseOf('a', 'href', 'javascript:run()') // => 'must link only to … its <a> holds href="javascript:run()".' */
const attributeScriptingClauseOf = (tag, name, written) => {
  if (name.startsWith('on')) return `must contain article sections, not a document, form or script: its <${tag}> holds the event attribute ${name}.`;
  return addressClauseOf(tag, name, written);
};
/** The clause a refusal of one start tag ends with, for its first attribute that {@link attributeScriptingClauseOf} refuses; called by {@link scriptingClauseOf}. @example tagScriptingClauseOf('<img src="flow.png" onerror="run()">') // => 'must contain article sections, not a document, form or script: its <img> holds the event attribute onerror.' */
const tagScriptingClauseOf = markup => {
  const tag = markup.slice(1, markup.search(/[\t\n\f\r />]/)).toLowerCase(), attributes = attributesOf(markup);
  // A script or a foreign address of any attribute is named first; an attribute an article does not need after.
  return firstClauseOf(attributes, ([name, written]) => attributeScriptingClauseOf(tag, name, written)) ?? firstClauseOf(attributes, attribute => allowlistClauseOf(tag, attribute));
};
/** Says where a page's content would run script of its own or lead elsewhere than a page, the web, mail or Codebook in the editor: an attribute whose name starts with `on` (an event attribute, with or without a value), and an address in {@link ADDRESS_ATTRIBUTES} that names another scheme than {@link ADDRESS_SCHEMES} and is no Codebook address ({@link CODEBOOK_ADDRESS_STARTS}). Without this, markup an agent writes when a repository's text steers it would run script on the reader's origin, which may ask the editor's model. Start tags alone are read, with their character references, as {@link withAttributeValues} reads them; a comment and the text, an escaped code example included, are passed over. Called by the page renderer after {@link unbalancedClauseOf} let the content through. @returns The clause the refusal ends with, naming the element and its attribute, or undefined for content that runs no script. @example scriptingClauseOf('<img src="flow.png" onerror="run()">') // => 'must contain article sections, not a document, form or script: its <img> holds the event attribute onerror.' */
export const scriptingClauseOf = html => {
  for (const [markup] of html.matchAll(COMMENT_OR_START_TAG)) {
    // A comment opens no element.
    const clause = markup.startsWith('<!--') ? undefined : tagScriptingClauseOf(markup);
    if (clause !== undefined) return clause;
  }
  return undefined;
};
/** The quote a changed attribute value is printed in: the author's single quotes, and double quotes otherwise, also where the author wrote the value bare, because the changed text may hold a space, which would end a bare value. Called by {@link withAttributeValues}. @example quoteOf('a') // => "'"; quoteOf(undefined) // => '"' */
const quoteOf = single => single === undefined ? '"' : "'";
/** Rewrites attribute values in the start tags of authored HTML and leaves its text and its comments alone, so an id a code example only mentions or a commented-out element carries is not touched; called by {@link contentIdsOf} and {@link slotAttributeCountOf} here and by the page renderer when it renames a content id. `rewrite` gets the attribute's name in lower case, its value as text (the publisher's character references read) and the value as written; it returns the text to print; a changed value is printed escaped and in quotes: the author's, or double quotes where the author used none. @example withAttributeValues('<h2 id="a">id="a"</h2>', (name, value) => name === 'id' ? 'b' : value) // => '<h2 id="b">id="a"</h2>' */
export const withAttributeValues = (html, rewrite) => html.replace(COMMENT_OR_START_TAG, markup => {
  if (markup.startsWith('<!--')) return markup;
  // The tag's name ends at the first space, slash or closing bracket; what follows are its attributes.
  const nameEnd = markup.search(/[\t\n\f\r />]/);
  return markup.slice(0, nameEnd) + markup.slice(nameEnd).replace(ATTRIBUTE, (attribute, lead, name, equals, double, single, bare) => {
    // An attribute without a value refers to nothing.
    if (equals === undefined) return attribute;
    const written = writtenValue(double, single, bare), text = attributeText(written), rewritten = rewrite(name.toLowerCase(), text, written);
    // An unchanged attribute keeps its exact text.
    return rewritten === text ? attribute : `${lead}${name}${equals}${quoteOf(single)}${escapeHtml(rewritten)}${quoteOf(single)}`;
  });
});
/** Lists the ids the elements of authored HTML carry, as a browser reads them: from start tags alone, with character references read. Called by {@link renderWikiDiagrams} for the ids a diagram generates, and by the page renderer for a page's outline and for the ids the reader uses itself. @example contentIdsOf('<h2 id="flow">Flow</h2><p id=note>…</p><!-- <p id="old"> --><code>&lt;p id="shown"&gt;</code>') // => Set { 'flow', 'note' } */
export const contentIdsOf = html => {
  const ids = new Set();
  withAttributeValues(html, (name, value) => { if (name === 'id') ids.add(value); return value; });
  return ids;
};
/** The attribute of the empty figure an agent writes where a diagram belongs. */
const DIAGRAM_SLOT = 'data-codebook-diagram';
/**
 * Builds the pattern of an empty figure slot whose attribute names a record; its second group is the record's id.
 * Called by {@link slotMarkupOf} for diagrams and for Explainer Patterns (`explainer-patterns.mjs`), so both read a slot alike.
 * @param attribute - The slot's attribute, one of {@link CONTENT_ATTRIBUTES}.
 * @returns The pattern.
 * @example slotPatternOf('data-codebook-diagram').exec('<figure data-codebook-diagram="flow"></figure>')[2] // => 'flow'
 */
const slotPatternOf = attribute => new RegExp(`<figure[\\t\\n\\f\\r ]+${attribute}=(["'])([A-Za-z][\\w-]{0,63})\\1[\\t\\n\\f\\r ]*>[\\t\\n\\f\\r ]*<\\/figure>`);
/** A comment, a slot or any other start tag, tried in that order at each `<` of authored HTML: the text of a slot inside a comment or inside another tag's quoted attribute value belongs to that comment or tag and is no slot. Called by {@link figureSlotsOf} and {@link withFilledSlots}. @example slotMarkupOf('data-codebook-diagram').global // => true */
const slotMarkupOf = attribute => new RegExp(`${COMMENT.source}|${slotPatternOf(attribute).source}|${START_TAG.source}`, 'g');
/**
 * Reads the figure slots of a page's content from its start tags, never from its text or its comments.
 * Called by {@link renderWikiDiagrams} and by `renderWikiExplainers` before they draw a figure.
 * @param contentHtml - The page's authored content.
 * @param attribute - The slot's attribute.
 * @returns
 * - `ids`: the ids of the empty figure slots that are elements of the page, in page order
 * - `hasCommentedSlot`: whether a comment holds the start of a slot, which would hide its figure from the learner
 * - `attributeCount`: how many elements carry the attribute, whatever element and value; more of them than `ids` means a slot that is not an empty figure
 * @example figureSlotsOf('<figure data-codebook-diagram="flow"></figure><!-- <figure data-codebook-diagram="old"></figure> -->', 'data-codebook-diagram') // => { ids: ['flow'], hasCommentedSlot: true, attributeCount: 1 }
 */
export function figureSlotsOf(contentHtml, attribute) {
  const markup = [...contentHtml.matchAll(slotMarkupOf(attribute))];
  const slotStart = new RegExp(`<figure[\\t\\n\\f\\r ]+${attribute}[\\t\\n\\f\\r ]*=`);
  let attributeCount = 0;
  withAttributeValues(contentHtml, (name, value) => { if (name === attribute) attributeCount += 1; return value; });
  return {
    // A match that is a slot carries the slot's id as its second group.
    ids: markup.map(([, , id]) => id).filter(id => id !== undefined),
    hasCommentedSlot: markup.some(([text]) => text.startsWith('<!--') && slotStart.test(text)),
    attributeCount,
  };
}
/**
 * Puts each drawn figure into its slot; every other piece of the content stays as written.
 * Called by {@link renderWikiDiagrams} and by `renderWikiExplainers` once every slot has its figure.
 * @param contentHtml - The page's content.
 * @param attribute - The slot's attribute.
 * @param figures - The figures' HTML by id.
 * @returns The content with its figures.
 * @example withFilledSlots('<figure data-codebook-diagram="flow"></figure>', 'data-codebook-diagram', new Map([['flow', '<figure>…</figure>']])) // => '<figure>…</figure>'
 */
export const withFilledSlots = (contentHtml, attribute, figures) => contentHtml.replace(slotMarkupOf(attribute), (markup, _quote, id) => id === undefined ? markup : figures.get(id));
/**
 * Lists the elements each slot stands in, so a figure the reader presses is not put into one that takes the press.
 * Called by `renderWikiExplainers`. The content is walked as {@link unbalancedClauseOf} walks it, which has found it balanced before.
 * @param html - The page's authored content.
 * @param attribute - The slot's attribute.
 * @returns For each start tag with the attribute, in page order, the names of the open elements around it, the innermost last.
 * @example slotAncestorsOf('<p><a href="#x"><figure data-codebook-explainer="open"></figure></a>', 'data-codebook-explainer') // => [['a']]
 */
export function slotAncestorsOf(html, attribute) {
  const open = [], ancestors = [];
  for (let index = html.indexOf('<'); index !== -1;) {
    const read = readAt(html, index);
    clauseAt(open, read);
    // The slot itself is the last element opened.
    if (read[1] !== undefined && attributesOf(read[1]).some(([name]) => name === attribute)) ancestors.push(open.slice(0, -1));
    index = html.indexOf('<', index + read[0].length);
  }
  return ancestors;
}
/** Whether an element of the content carries the id of a generated figure, or one that starts like the ids inside it. Called for each figure by {@link renderWikiDiagrams} and `renderWikiExplainers`. @example isFigureIdTaken(['codebook-diagram-4-flow-title'], 'codebook-diagram-4-flow') // => true */
export const isFigureIdTaken = (contentIds, figureId) => contentIds.some(id => id === figureId || id.startsWith(`${figureId}-`));
/** A diagram record with the words of its drawing as a drawing shows them: without Markdown's backticks around code. Its caption is article text and keeps them ({@link withInlineCode}). Called by {@link renderWikiDiagrams} for a record {@link validateDiagram} accepted. */
const withPlainLabels = diagram => {
  const plain = part => ({ ...part, label: withoutCodeMarks(part.label), ...(part.condition === undefined ? {} : { condition: withoutCodeMarks(part.condition) }) });
  return { ...diagram, title: withoutCodeMarks(diagram.title), nodes: diagram.nodes.map(plain), edges: diagram.edges.map(plain) };
};
/** The list under a drawing: what each node and each arrow says, with the source lines it stands on. Called by {@link renderWikiDiagrams}. @param resolveReference - Answers a citation's link after it compared the quote with the source. */
async function evidenceOf(diagram, resolveReference) {
  const labels = new Map(diagram.nodes.map(({ id, label }) => [id, label])), entries = [];
  for (const element of [...diagram.nodes, ...diagram.edges]) {
    const links = [];
    for (const reference of element.sources) links.push(`${await resolveReference(reference, true)}<pre><code>${escapeHtml(reference.quote)}</code></pre>`);
    const meaning = 'from' in element ? `${labels.get(element.from)} → ${labels.get(element.to)}: ${element.label}${element.condition ? ` (when ${element.condition})` : ''}` : element.label;
    entries.push(`<li><strong>${escapeHtml(meaning)}</strong><div>${links.join('')}</div></li>`);
  }
  return entries.join('');
}
/** Replaces exact article slots after verifying each graph's cited source through the page resolver. The slots, the elements that carry the slot attribute and the ids of the content are read from the content's start tags, never from its text or its comments. @example await renderWikiDiagrams(page, resolveReference) */
export async function renderWikiDiagrams(page, resolveReference) {
  const diagrams = page.diagrams ?? [];
  if (!Array.isArray(diagrams) || diagrams.length > LIMITS.diagrams) throw new Error('A Wiki page supports at most 24 diagrams.');
  const { ids: slots, hasCommentedSlot, attributeCount } = figureSlotsOf(page.contentHtml, DIAGRAM_SLOT);
  // A commented slot would hide its generated figure from the learner, also in a comment that never ends.
  if (hasCommentedSlot) throw new Error('Diagram figure slots must not be inside HTML comments.');
  if (attributeCount !== slots.length || slots.length !== diagrams.length) throw new Error('Every diagram needs exactly one empty figure slot.');
  // The ids the elements of the content really carry: an id a code example or a comment only shows collides with nothing.
  const ids = new Set(), rendered = new Map(), contentIds = [...contentIdsOf(page.contentHtml)];
  for (const record of diagrams) {
    validateDiagram(record);
    const diagram = withPlainLabels(record);
    if (ids.has(diagram.id) || slots.filter(slot => slot === diagram.id).length !== 1) throw new Error('Diagram IDs and slots must match exactly once.');
    ids.add(diagram.id);
    const prefix = `codebook-diagram-${diagram.id.length}-${diagram.id}`;
    if (isFigureIdTaken(contentIds, prefix)) throw new Error('Article IDs must not collide with generated diagram IDs.');
    const graph = drawingSvg(diagram, diagram.kind === 'flow' ? fittingFlowOf(diagram) : sequenceOf(diagram), prefix);
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${graph.width}" height="${graph.height}" viewBox="0 0 ${graph.width} ${graph.height}" role="img" aria-labelledby="${prefix}-title"><title id="${prefix}-title">${escapeHtml(diagram.title)}</title><defs><marker id="${prefix}-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto"><path d="M0 0 L10 5 L0 10 z" fill="var(--link)"/></marker></defs>${graph.content}</svg>`;
    rendered.set(diagram.id, `<figure class="codebook-diagram" id="${prefix}"><div class="diagram-canvas" tabindex="0" role="region" aria-label="${escapeHtml(diagram.title)}">${svg}</div><figcaption>${withInlineCode(escapeHtml(diagram.caption))}</figcaption><details><summary>Diagram relationships and sources</summary><ul>${await evidenceOf(diagram, resolveReference)}</ul></details></figure>`);
  }
  return withFilledSlots(page.contentHtml, DIAGRAM_SLOT, rendered);
}
