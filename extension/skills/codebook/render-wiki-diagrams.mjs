import { flowLayoutOf, sequenceLayoutOf, TEXT } from './diagram-layout.mjs';

/** Bounds of the diagram records; `markupExcerpt`: how many characters of a page's content a refusal quotes from the place it names ({@link unreadMarkupOf}) or from the attribute value it names ({@link addressFaultOf}); and `namedPlaces`: how many places of one kind it names ({@link firstPlacesOf}). */
const LIMITS = { diagrams: 24, nodes: 24, edges: 64, nodeLabel: 80, edgeLabel: 80, condition: 120, references: 8, markupExcerpt: 40, namedPlaces: 20 };
const EDGE_KINDS = new Set(['call', 'return', 'data', 'containment', 'branch', 'pending']);
const IDENTIFIER = /^[A-Za-z][\w-]{0,63}$/;

/** Escapes metadata shared by the page and diagram renderers. @example escapeHtml('<name>') // '&lt;name&gt;' */
export const escapeHtml = value => String(value).replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);

/** Rejects misspelled graph fields before rendering can silently ignore them, and names them. @example record({ id: 'a' }, ['id'], 'A node') */
function record(value, keys, context) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${context} has to be an object with ${keys.join(', ')}.`);
  const unknown = Object.keys(value).filter(key => !keys.includes(key));
  if (unknown.length) throw new Error(`${context} has no field ${unknown.map(key => `“${key.slice(0, LIMITS.markupExcerpt)}”`).join(', ')}; its fields are ${keys.join(', ')}.`);
}

/** Bounds readable labels rather than truncating source meaning. @example text('Call service', 80, 'The label of edge call') */
function text(value, maximum, context) {
  if (typeof value !== 'string' || !value.trim() || value.length > maximum || /[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(value)) throw new Error(`${context} needs 1–${maximum} characters${typeof value === 'string' && value.length > maximum ? `; it has ${value.length}` : ''}.`);
}

/** Whether a value is a list that holds something, and at most `maximum` entries. Called by {@link references} and {@link validateFrame}. @example isFilledList([1], 2) // => true */
const isFilledList = (value, maximum) => Array.isArray(value) && value.length > 0 && value.length <= maximum;
/** Whether a citation names whole lines from 1 on, the last one not before the first. Called by {@link references}. @example hasLineRange({ line: 2, endLine: 4 }) // => true */
const hasLineRange = ({ line, endLine }) => Number.isSafeInteger(line) && Number.isSafeInteger(endLine) && line >= 1 && endLine >= line;
/** Requires explicit cited evidence for each authored graph element. @example references(node.sources, 'node a') */
function references(values, context) {
  if (!isFilledList(values, LIMITS.references)) throw new Error(`${context} needs 1–${LIMITS.references} source references.`);
  for (const reference of values) {
    record(reference, ['path', 'line', 'endLine', 'quote'], `A source of ${context}`);
    if (!hasLineRange(reference)) throw new Error(`${context} needs an explicit source line range.`);
    text(reference.quote, 8000, `The quotation of ${context}`);
  }
}

/** Whether an id is safe in markup and not used yet. Called by {@link validateNode} and {@link validateEdge}. @example isNewId('a', new Set(['a'])) // => false */
const isNewId = (id, used) => typeof id === 'string' && IDENTIFIER.test(id) && !used.has(id);
/** Whether a flow node names a place among the others, which is a hint and may be missing, as a number. Called by {@link validateNode}. @example isPlaceHint(undefined) // => true; isPlaceHint('2') // => false */
const isPlaceHint = value => value === undefined || Number.isFinite(value);
/** The form of an id, as a refusal tells it. */
const ID_RULE = 'an id begins with a letter and holds letters, digits, “_” and “-”, at most 64.';
/** The id by which a refusal names a node or an edge, also one that is no id. Called by {@link validateNode} and {@link validateEdge}. @example idOf({}) // => '(without id)' */
const idOf = part => typeof part?.id === 'string' && part.id !== '' ? part.id.slice(0, LIMITS.nodeLabel) : '(without id)';
/** Refuses a node with other fields than its kind of diagram has, an id used before, or no evidence. Called by {@link diagramProblemsOf}. @param nodeIds - The ids of the nodes before it, to which its own is added. */
function validateNode(node, isFlow, nodeIds) {
  record(node, isFlow ? ['id', 'label', 'row', 'column', 'sources'] : ['id', 'label', 'sources'], `Node ${idOf(node)}`);
  if (!isNewId(node.id, nodeIds)) throw new Error(`Node ${idOf(node)}: node ids have to be distinct; ${ID_RULE}`);
  text(node.label, LIMITS.nodeLabel, `The label of node ${node.id}`); references(node.sources, `Node ${node.id}`);
  if (![node.row, node.column].every(isPlaceHint)) throw new Error(`Node ${node.id}: row and column are numbers, or left out; Codebook lays the flow out from its arrows.`);
  nodeIds.add(node.id);
}
/** Refuses an edge that joins an unknown node, has an id used before, no known kind, no evidence, or no condition where its kind needs one. Called by {@link diagramProblemsOf}. */
function validateEdge(edge, nodeIds, edgeIds) {
  record(edge, ['id', 'from', 'to', 'label', 'kind', 'condition', 'sources'], `Edge ${idOf(edge)}`);
  if (!isNewId(edge.id, edgeIds)) throw new Error(`Edge ${idOf(edge)}: edge ids have to be distinct; ${ID_RULE}`);
  if (![edge.from, edge.to].every(id => nodeIds.has(id))) throw new Error(`Edge ${edge.id} references an unknown node: “from” and “to” name the ids of nodes of this diagram.`);
  if (!EDGE_KINDS.has(edge.kind)) throw new Error(`Edge ${edge.id} needs a supported relationship kind: ${[...EDGE_KINDS].join(', ')}.`);
  text(edge.label, LIMITS.edgeLabel, `The label of edge ${edge.id}`); references(edge.sources, `Edge ${edge.id}`);
  if (edge.condition !== undefined || ['branch', 'pending'].includes(edge.kind)) text(edge.condition, LIMITS.condition, `The condition of edge ${edge.id}, which its kind “${edge.kind}” ${['branch', 'pending'].includes(edge.kind) ? 'has to have' : 'may have'},`);
  edgeIds.add(edge.id);
}
/** Checks what a diagram says about itself, before its parts. Called by {@link diagramProblemsOf}. */
function validateFrame(diagram) {
  record(diagram, ['id', 'title', 'caption', 'kind', 'nodes', 'edges'], 'A diagram');
  if (!isNewId(diagram.id, new Set())) throw new Error(`A diagram needs an id of its own; ${ID_RULE}`);
  text(diagram.title, 140, 'Its title'); text(diagram.caption, 1000, 'Its caption');
  if (!['flow', 'sequence'].includes(diagram.kind)) throw new Error('Its kind has to be flow or sequence.');
  if (!isFilledList(diagram.nodes, LIMITS.nodes) || !Array.isArray(diagram.edges) || diagram.edges.length > LIMITS.edges) throw new Error(`It needs “nodes”, 1–${LIMITS.nodes}, and “edges”, at most ${LIMITS.edges}. Split a larger one by its meaning.`);
}
/** The sentence of a check that refuses, or undefined. Called by {@link diagramProblemsOf}. */
const problemOf = check => { try { check(); } catch (error) { return error.message; } };
/**
 * Lists what is wrong with a diagram, so that a chat repairs all of it at once.
 *
 * Node order never creates a relationship: each edge names its own nodes, evidence and kind. Where a node is refused its edges are not looked at, since they would be refused for that node alone.
 * Called by {@link renderWikiDiagrams} for each record.
 *
 * @param diagram - The record as its author wrote it.
 * @returns A sentence for each problem; none for a diagram that can be drawn.
 * @example diagramProblemsOf({ id: 'way', kind: 'tree', … }) // => ['Its kind has to be flow or sequence.']
 */
function diagramProblemsOf(diagram) {
  const frame = problemOf(() => validateFrame(diagram));
  if (frame !== undefined) return [frame];
  const nodeIds = new Set(), edgeIds = new Set();
  const nodes = diagram.nodes.map(node => problemOf(() => validateNode(node, diagram.kind === 'flow', nodeIds))).filter(Boolean);
  return nodes.length ? nodes : diagram.edges.map(edge => problemOf(() => validateEdge(edge, nodeIds, edgeIds))).filter(Boolean);
}

/** Emits escaped, visible SVG text, its lines around the middle of a box. Called by {@link nodeSvg} and {@link edgeSvg}. @example svgText(['Call'], { x: 0, y: 0, width: 60, height: 36 }) */
function svgText(lines, box) {
  const x = box.x + box.width / 2, y = box.y + (box.height - lines.length * TEXT.line) / 2 + TEXT.size;
  // The space at the end of a broken line counts for its middle; half of it moves the words back there.
  return `<text x="${x}" y="${y}" text-anchor="middle" fill="var(--text)" font-size="${TEXT.size}">${lines.map((line, index) => `<tspan x="${line.endsWith(' ') ? x + 2 : x}" dy="${index ? TEXT.line : 0}">${escapeHtml(line)}</tspan>`).join('')}</text>`;
}
/** Emits a rectangle. Called by {@link nodeSvg} and {@link edgeSvg}. */
const svgBox = ({ x, y, width, height }, look) => `<rect x="${x}" y="${y}" width="${width}" height="${height}" ${look}/>`;
/** Draws a named part without deriving calls from its position. Called by {@link drawingSvg}. */
const nodeSvg = (node, box) => `<g data-node-id="${node.id}">${svgBox(box, 'rx="5" fill="var(--panel)" stroke="var(--border)"')}${svgText(box.lines, box)}</g>`;
/** What an arrow says, in the language its author wrote it in: its condition stands in square brackets, as on the drawing. Called by {@link edgeSvg} and {@link evidenceOf}. @example meaningOf({ label: 'throws', condition: 'no note' }) // => '[no note] throws' */
const meaningOf = ({ label, condition }) => condition ? `[${condition}] ${label}` : label;
/** Binds path, operation and condition to one edge ID, including reverse and pending paths. Called by {@link drawingSvg}. */
function edgeSvg({ edge, path, label }, prefix) {
  const dashed = ['return', 'pending'].includes(edge.kind) ? ' stroke-dasharray="5 4"' : '';
  // The label interrupts its own arrow: the box behind it has the colour of the page.
  return `<g data-edge-id="${edge.id}" data-from="${edge.from}" data-to="${edge.to}" data-kind="${edge.kind}" role="group" aria-label="${escapeHtml(meaningOf(edge))}"><path d="${path}" fill="none" stroke="var(--link)" stroke-width="1.5"${dashed} marker-end="url(#${prefix}-arrow)"/>${svgBox(label.box, 'fill="var(--bg)"')}${svgText(label.lines, label.box)}</g>`;
}
/** Draws a laid out diagram: the lifelines of a sequence below everything, then the arrows, then the nodes. Called by {@link figureOf}. @returns The SVG's content with its width and height. */
function drawingSvg(diagram, prefix) {
  const { boxes, arrows, lifelines = [], width, height } = diagram.kind === 'flow' ? flowLayoutOf(diagram) : sequenceLayoutOf(diagram);
  const lines = lifelines.map(({ x, from, to }) => `<path d="M${x} ${from} V${to}" stroke="var(--border)" stroke-dasharray="4 4"/>`);
  return { width, height, content: [...lines, ...arrows.map(arrow => edgeSvg(arrow, prefix)), ...diagram.nodes.map(node => nodeSvg(node, boxes.get(node.id)))].join('') };
}

/** A comment of authored HTML as a browser reads it: it ends at `-->` or at `--!>`, at once when it is `<!-->` or `<!--->`, and otherwise never: a browser then reads everything after its start as comment, up to the end of the document. */
const COMMENT = /<!--(?:-?>|[\s\S]*?(?:--!?>|$))/;
/** A start tag of authored HTML, read up to the `>` that ends it as a browser reads it: a quoted attribute value may hold a `>`, and a `<` inside the tag is a character of it (a bare attribute value `<!--` starts no comment). Text and an escaped code example hold no `<` before a letter, so they are never read as a tag. */
const START_TAG = /<[A-Za-z][^>"']*(?:(?:"[^"]*"|'[^']*')[^>"']*)*>/;
/** A comment or a start tag of authored HTML, the two things {@link withAttributeValues} and {@link scriptingClausesOf} tell apart from text. A comment is passed over whole, so an element inside it is no element of the page. */
const COMMENT_OR_START_TAG = new RegExp(`${COMMENT.source}|${START_TAG.source}`, 'g');
/** White space inside a tag is what a browser separates at there: tab, line feed, form feed, carriage return and space. Another space character (a no-break space) is a character of a name or of a bare value, so the patterns below name these five and never JavaScript's wider class. */
/** One attribute of a start tag, read in the order a browser reads them: what stands before its name (spaces, a slash, or nothing after a closing quote), its name, and, when it has a value, its equals sign and the value in double quotes, in single quotes or bare. */
const ATTRIBUTE = /([\t\n\f\r /]*)([^\t\n\f\r "'<>/=]+)(?:([\t\n\f\r ]*=[\t\n\f\r ]*)(?:"([^"]*)"|'([^']*)'|([^\t\n\f\r "'=<>`]+)))?/g;
/** A character reference in an attribute value: decimal, hexadecimal, or one of the five named ones an author writes into an address or an id. */
const CHARACTER_REFERENCE = /&(?:#(\d+)|#[xX]([0-9a-fA-F]+)|(amp|lt|gt|quot|apos));/g;
const NAMED_CHARACTERS = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
/** The character a numeric reference names; the replacement character for a number that names none. Called by {@link attributeText}. @example referencedCharacter('45', 10) // => '-' */
const referencedCharacter = (digits, radix) => { const codePoint = Number.parseInt(digits, radix); return codePoint > 0 && codePoint <= 0x10ffff ? String.fromCodePoint(codePoint) : '�'; };
/** Reads an attribute value as a browser does: every character reference becomes its character, so an id or an address written with an entity compares as the text it means. Called by {@link withAttributeValues} and {@link addressFaultOf}. @example attributeText('a&amp;b.html#qa&#45;form') // => 'a&b.html#qa-form' */
const attributeText = value => value.replace(CHARACTER_REFERENCE, (_reference, decimal, hexadecimal, name) => NAMED_CHARACTERS[name] ?? referencedCharacter(decimal ?? hexadecimal, decimal === undefined ? 16 : 10));
/** An attribute's value as written, in whichever of the three forms {@link ATTRIBUTE} matched it. Called by {@link withAttributeValues} and {@link attributesOf}. @example writtenValue(undefined, 'a', undefined) // => 'a' */
const writtenValue = (double, single, bare) => double ?? single ?? bare;
/** What the publisher reads exactly as a browser does at a `<` of authored HTML, tried at that `<` alone: a comment that ends; an end tag; a start tag (the first group; the slash that closes it at once, if it has one, is the second) whose attributes are separated by spaces or follow a closing quote and whose values are quoted, or bare without a character a browser takes for an error there (a quotation mark, `<`, `=` or a backtick); or a `<` before a character that starts no tag, which is text. Anything else at a `<` (`<?`, `<!` without `--`, a CDATA section, a quote that is no attribute's value, a tag or a quoted value that never ends, an end tag with an attribute) a browser reads by rules this publisher does not follow. */
const READ_EXACTLY = /<!--(?:-?>|[\s\S]*?--!?>)|<\/[A-Za-z][A-Za-z0-9:._-]*[\t\n\f\r ]*>|(<[A-Za-z][A-Za-z0-9:._-]*(?:(?:[\t\n\f\r ]+|(?<=["']))[^\t\n\f\r "'<>/=]+(?:[\t\n\f\r ]*=[\t\n\f\r ]*(?:"[^"]*"|'[^']*'|[^\t\n\f\r "'<>=`]+))?)*[\t\n\f\r ]*(\/?)>)|<(?![A-Za-z!/?])/y;
/** The attributes of a start tag as {@link ATTRIBUTE} reads them: for each its name in lower case and its value as written (an empty text without one). Called by {@link isTagReadExactly} and {@link tagFaultsOf}. @example attributesOf('<h2 id="a" hidden>') // => [['id', 'a'], ['hidden', '']] */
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
/**
 * Takes elements out of authored HTML: their tags, and of some of them all they hold.
 * Why: a page is refused for these elements, and what goes with them (an attribute, a tag that never closes, the text of a script) is no second mistake of its author.
 * Called by the page renderer before its other checks of such a page. Each `<` is read once, as in {@link unbalancedClauseOf}.
 * @param html - Content that {@link unreadMarkupOf} let through.
 * @param names - The elements, in lower case.
 * @param heldNames - Those of them whose content goes too; one that is never closed loses its tag alone.
 * @returns The content without them.
 * @example withoutElements('<main><p>a</p></main><style>p{}</style>', new Set(['main', 'style']), new Set(['style'])) // => '<p>a</p>'
 */
export const withoutElements = (html, names, heldNames) => {
  let kept = '', from = 0, inside;
  for (const { name, isStart, index, end } of tagsNamed(html, names)) {
    // Inside such an element only its own end counts.
    if (inside !== undefined && (isStart || name !== inside)) continue;
    if (inside === undefined) kept += html.slice(from, index);
    from = end;
    inside = inside === undefined && isStart && heldNames.has(name) ? name : undefined;
  }
  return kept + html.slice(from);
};
/** Lists the tags of some elements in authored HTML, in their order. Called by {@link withoutElements}. @example tagsNamed('<p>a</p><i>b</i>', new Set(['p'])) // => [{ name: 'p', isStart: true, index: 0, end: 3 }, { name: 'p', isStart: false, index: 4, end: 8 }] */
function tagsNamed(html, names) {
  const tags = [];
  for (let index = html.indexOf('<'), end; index !== -1; index = html.indexOf('<', end)) {
    const [markup, startTag] = readAt(html, index), name = /^<\/?[A-Za-z]/.test(markup) ? nameOf(markup) : undefined;
    end = index + markup.length;
    if (names.has(name)) tags.push({ name, isStart: startTag !== undefined, index, end });
  }
  return tags;
}
/** Takes Markdown's backticks around code out of a text that shows no markup: a title, an entry of an outline or the words in a drawing. Called by `renderWikiPages` and {@link withPlainLabels}. @example withoutCodeMarks('How `save` ends') // => 'How save ends' */
export const withoutCodeMarks = text => text.replace(CODE_SPAN, '$1');
/** The schemes an address in a page's content may name for any place: the web's and mail's. Any other (`javascript:`, `data:`, `file:` …) is refused by {@link scriptingClausesOf}, except Codebook's own editor addresses ({@link CODEBOOK_ADDRESS_STARTS}). */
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
/** Whether a page's content may give an element an attribute: one of {@link CONTENT_ATTRIBUTES}, an `aria-` attribute, or `src` on an image (`<img>`, or `<image>`, which a browser reads as `<img>`). Called by {@link attributeFaultOf}. @example isAllowedAttribute('img', 'src') // => true; isAllowedAttribute('p', 'style') // => false */
const isAllowedAttribute = (tag, name) => CONTENT_ATTRIBUTES.has(name) || name.startsWith('aria-') || (name === 'src' && ['img', 'image'].includes(tag));
/** What no address may hold, whatever it names: a number reference after the publisher read the ones it reads (`&#58` without its semicolon, which a browser reads as a colon wherever it stands), or two slashes or backslashes in any mix at its start (`//host/x`, `\\\\host\\share\\x`, `/\\host/x`), which a page opened from disk on Windows reads as a network path (`file://host/…`): an image there fetches it over SMB without a click and may send the learner's NTLM credentials. Called by {@link isAcceptedAddress}. */
const REFUSED_IN_ANY_ADDRESS = /&#|^[/\\]{2}/;
/** Whether {@link addressFaultOf} accepts one address, its character references read by {@link attributeText}, as a browser reads it: without the spaces and control characters at its ends and without any tab or line break in it. Without a colon before its first slash, question mark or number sign it is a relative path or a fragment, unless a reference this publisher does not read stands there, which a browser may read as a colon or a tab: a named one with its semicolon (`&colon;`, `&Tab;`). A number without its semicolon (`&#58`) a browser reads too, wherever it stands, and its `#` would end the part the colon is looked for in, so an address that holds `&#` after its references were read is refused. A name without a semicolon a browser reads only from its short table of old names, none of which is a colon, a letter or a space, so `a&b.html` is a path. @example isAcceptedAddress('pages/flow.html#start') // => true; isAcceptedAddress('a&b.html') // => true; isAcceptedAddress('java\tscript:run()') // => false; isAcceptedAddress('javascript&colon;run()') // => false; isAcceptedAddress('javascript&#58run()') // => false; isAcceptedAddress('\\\\host\\share\\x.png') // => false */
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
/** The addresses one attribute value holds: for `srcset` the address of each candidate, split at every comma, so a comma inside an address can only add a refusal; the whole value otherwise. Called by {@link addressFaultOf}. @example addressesOf('srcset', 'small.png 1x, large.png 2x') // => ['small.png', 'large.png'] */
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
/** Reads an attribute value as a browser's tokenizer reads it ({@link browserNumber}, {@link browserName}), a raw NUL as the replacement character, where {@link attributeText} reads only the references the publisher writes: `/&sol;host/x` is `//host/x` for a browser. Called by {@link addressFaultOf}. @example browserText('/&sol;host/x') // => '//host/x' */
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

/** What is wrong with an address attribute when one of its addresses names another scheme than {@link ADDRESS_SCHEMES}, is no Codebook address ({@link CODEBOOK_ADDRESS_STARTS}) or is a network path, read as the publisher reads it ({@link attributeText}) or as a browser does ({@link browserText}). Called by {@link attributeFaultOf} and by the page renderer, which tells no second fault of such an address. @returns The rule and the place, or undefined for an attribute that is no address or leads nowhere else. @example addressFaultOf('a', 'href', 'javascript:run()').place // => 'its <a> holds href="javascript:run()"' */
export const addressFaultOf = (tag, name, written) => ADDRESS_ATTRIBUTES.has(name) && [attributeText(written), browserText(written)].some(text => !addressesOf(name, text).every(isAcceptedAddress))
  ? { rule: 'must link only to a relative path, a #fragment, an http, https or mailto address, or Codebook’s own vscode://laststance.codebook/, cursor://laststance.codebook/, devin://laststance.codebook/ or antigravity-ide://laststance.codebook/ address', place: `its <${tag}> holds ${name}="${written.slice(0, LIMITS.markupExcerpt).replace(/[\t\n\f\r ]+/g, ' ')}"` }
  : undefined;
/** What is wrong with one attribute of a start tag: it is an event attribute, it holds an address of another scheme ({@link addressFaultOf}), or an article does not need it ({@link isAllowedAttribute}). Called by {@link tagFaultsOf}. @returns The rule it breaks and its place, or undefined for an attribute a page may carry. @example attributeFaultOf('p', ['style', 'color:red']).place // => 'its <p> holds style' */
const attributeFaultOf = (tag, [name, written]) => {
  if (name.startsWith('on')) return { rule: 'must contain article sections, not a document, form or script', place: `its <${tag}> holds the event attribute ${name}` };
  const address = addressFaultOf(tag, name, written);
  if (address !== undefined || isAllowedAttribute(tag, name)) return address;
  return { rule: `must give its elements only the attributes an article needs (${CONTENT_ATTRIBUTE_LIST})`, place: `its <${tag}> holds ${name}` };
};
/** What is wrong with the attributes of one start tag. Called by {@link scriptingClausesOf}. @example tagFaultsOf('<img src="flow.png" onerror="run()">').length // => 1 */
const tagFaultsOf = markup => {
  const tag = markup.slice(1, markup.search(/[\t\n\f\r />]/)).toLowerCase();
  return attributesOf(markup).map(attribute => attributeFaultOf(tag, attribute)).filter(Boolean);
};
/** Names the first {@link LIMITS}.namedPlaces of the places a refusal is about, and the number of the others. Called by {@link scriptingClausesOf} and, for the elements an article must not hold, by the page renderer. @example firstPlacesOf(['it holds <form>', '<main>']) // => 'it holds <form>, <main>' */
export const firstPlacesOf = places => `${places.slice(0, LIMITS.namedPlaces).join(', ')}${places.length > LIMITS.namedPlaces ? ` and ${places.length - LIMITS.namedPlaces} more` : ''}`;
/** Says where a page's content would run script of its own, lead elsewhere than a page, the web, mail or Codebook in the editor, or give an element an attribute an article does not need: an attribute whose name starts with `on` (an event attribute, with or without a value), an address in {@link ADDRESS_ATTRIBUTES} that names another scheme than {@link ADDRESS_SCHEMES} and is no Codebook address ({@link CODEBOOK_ADDRESS_STARTS}), and one outside {@link CONTENT_ATTRIBUTES}. Without this, markup an agent writes when a repository's text steers it would run script on the reader's origin, which may ask the editor's model. Start tags alone are read, with their character references, as {@link withAttributeValues} reads them; a comment and the text, an escaped code example included, are passed over. Called by the page renderer after {@link unreadMarkupOf} let the content through. @returns For each rule that is broken the clause its refusal ends with, naming every different element with its attribute, so that the author corrects them together; none for content that runs no script. @example scriptingClausesOf('<img src="flow.png" onerror="run()">') // => ['must contain article sections, not a document, form or script: its <img> holds the event attribute onerror.'] */
export const scriptingClausesOf = html => {
  const placesByRule = new Map();
  for (const [markup] of html.matchAll(COMMENT_OR_START_TAG)) {
    // A comment opens no element.
    if (markup.startsWith('<!--')) continue;
    for (const { rule, place } of tagFaultsOf(markup)) placesByRule.set(rule, (placesByRule.get(rule) ?? new Set()).add(place));
  }
  return [...placesByRule].map(([rule, places]) => `${rule}: ${firstPlacesOf([...places])}.`);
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
/** Lists the ids the elements of authored HTML carry, as a browser reads them: from start tags alone, with character references read. Called by {@link slotProblemsOf} for the ids a diagram generates, and by the page renderer for a page's outline and for the ids the reader uses itself. @example contentIdsOf('<h2 id="flow">Flow</h2><p id=note>…</p><!-- <p id="old"> --><code>&lt;p id="shown"&gt;</code>') // => Set { 'flow', 'note' } */
export const contentIdsOf = html => {
  const ids = new Set();
  withAttributeValues(html, (name, value) => { if (name === 'id') ids.add(value); return value; });
  return ids;
};
/** The attribute of the empty figure an agent writes where a diagram belongs. */
export const DIAGRAM_SLOT = 'data-codebook-diagram';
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
/** A diagram record with the words of its drawing as a drawing shows them: without Markdown's backticks around code. Its caption is article text and keeps them ({@link withInlineCode}). Called by {@link figureOf} for a record in which {@link diagramProblemsOf} found nothing wrong. */
const withPlainLabels = diagram => {
  const plain = part => ({ ...part, label: withoutCodeMarks(part.label), ...(part.condition === undefined ? {} : { condition: withoutCodeMarks(part.condition) }) });
  return { ...diagram, title: withoutCodeMarks(diagram.title), nodes: diagram.nodes.map(plain), edges: diagram.edges.map(plain) };
};
/** Whether what an author writes needs no other language than Codebook's own words, which are English; so it is for a Wiki that names none. Called by {@link figureOf} and `renderWikiExplainers`. @example isEnglish('en-GB') // => true */
export const isEnglish = (language = 'en') => /^en(?:-|$)/i.test(language);
/** The most characters of one line of cited code that a page shows. A minified or generated line holds thousands, and nobody reads past them to the next one; the link beside the code opens the whole line. Read by {@link shownQuote} and by `CODE_LIMITS` of the figures. */
export const MOST_LINE_CHARACTERS = 400;
/** What stands behind a line that is cut. It is text and no decoration, so somebody who copies the line, or hears it, learns that it goes on. Called by {@link shownQuote} and by `cutNote` of the figures. @example cutNoteOf(3214) // => ' [cut: this line has 3,214 characters]' */
export const cutNoteOf = length => ` [cut: this line has ${length.toLocaleString('en-US')} characters]`;
/** A piece of a line without the half of a character that a cut left at one of its ends. Called wherever a line is cut. @example withoutHalfCharacters('a\ud83d') // => 'a' */
export const withoutHalfCharacters = piece => piece.replace(/^[\udc00-\udfff]|[\ud800-\udbff]$/g, '');
/** The quotation of a citation as HTML, a very long line cut with a note of its length ({@link MOST_LINE_CHARACTERS}). Called by {@link evidenceOf}. @example shownQuote('a < b') // => 'a &lt; b' */
const shownQuote = quote => quote.split('\n').map(line => line.length <= MOST_LINE_CHARACTERS ? escapeHtml(line) : `${escapeHtml(withoutHalfCharacters(line.slice(0, MOST_LINE_CHARACTERS - 1)))}…<i class="line-cut" lang="en">${cutNoteOf(line.length)}</i>`).join('\n');
/** The list under a drawing: what each node and each arrow says, with the source lines it stands on. Called by {@link figureOf}. @param resolveReference - Answers a citation's link after it compared the quote with the source. @param problems - Takes what is wrong with a citation; the ones after it are looked at all the same. */
async function evidenceOf(diagram, resolveReference, problems) {
  const labels = new Map(diagram.nodes.map(({ id, label }) => [id, label])), entries = [];
  for (const element of [...diagram.nodes, ...diagram.edges]) {
    const links = [];
    for (const reference of element.sources) {
      const link = await resolveReference(reference, true).catch(error => { problems.push(error.message); });
      links.push(`${link}<pre><code>${shownQuote(reference.quote)}</code></pre>`);
    }
    const meaning = 'from' in element ? `${labels.get(element.from)} → ${labels.get(element.to)}: ${meaningOf(element)}` : element.label;
    entries.push(`<li><strong>${escapeHtml(meaning)}</strong><div>${links.join('')}</div></li>`);
  }
  return entries.join('');
}
/** The id of a printed diagram; the ids inside it begin with it. The length keeps one diagram's ids from starting like another's. Called by {@link slotProblemsOf} and {@link figureOf}. @example diagramFigureIdOf('flow') // => 'codebook-diagram-4-flow' */
const diagramFigureIdOf = id => `codebook-diagram-${id.length}-${id}`;
/** Splits the diagrams of a page into those that can be drawn and what is wrong with the others. Called by {@link renderWikiDiagrams}. */
function drawableIn(diagrams) {
  const drawable = [], problems = [];
  for (const [index, record] of diagrams.entries()) {
    const found = diagramProblemsOf(record);
    problems.push(...found.map(problem => `Diagram ${typeof record?.id === 'string' ? record.id : index + 1}: ${problem}`));
    if (!found.length) drawable.push(record);
  }
  return { drawable, problems };
}
/** Says why the diagrams of a page do not fit the figure slots of its content, once every record has its form. Called by {@link renderWikiDiagrams}. @returns The sentence, or none where each diagram has one slot of its own. */
function slotProblemsOf(diagrams, slots, contentHtml) {
  const contentIds = [...contentIdsOf(contentHtml)], ids = new Set(diagrams.map(({ id }) => id));
  if (ids.size !== diagrams.length || slots.some(slot => !ids.has(slot)) || new Set(slots).size !== slots.length) return ['Diagram IDs and slots must match exactly once.'];
  // The ids the elements of the content really carry: an id a code example or a comment only shows collides with nothing.
  return diagrams.some(({ id }) => isFigureIdTaken(contentIds, diagramFigureIdOf(id))) ? ['Article IDs must not collide with generated diagram IDs.'] : [];
}
/** Prints one diagram as a figure: its drawing, its caption and its sources. Called by {@link renderWikiDiagrams} for a record in which {@link diagramProblemsOf} found nothing wrong. @param tools - `language` of the page, and `resolveReference` and `problems` as {@link evidenceOf} takes them. */
async function figureOf(record, { language, resolveReference, problems }) {
  const diagram = withPlainLabels(record), prefix = diagramFigureIdOf(diagram.id), graph = drawingSvg(diagram, prefix);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${graph.width}" height="${graph.height}" viewBox="0 0 ${graph.width} ${graph.height}" role="img" aria-labelledby="${prefix}-title"><title id="${prefix}-title">${escapeHtml(diagram.title)}</title><defs><marker id="${prefix}-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto"><path d="M0 0 L10 5 L0 10 z" fill="var(--link)"/></marker></defs>${graph.content}</svg>`;
  return `<figure class="codebook-diagram" id="${prefix}"><div class="diagram-canvas" tabindex="0" role="region" aria-label="${escapeHtml(diagram.title)}">${svg}</div><figcaption>${withInlineCode(escapeHtml(diagram.caption))}</figcaption><details><summary${isEnglish(language) ? '' : ' lang="en"'}>Diagram relationships and sources</summary><ul>${await evidenceOf(diagram, resolveReference, problems)}</ul></details></figure>`;
}
/** Replaces exact article slots after verifying each graph's cited source through the page resolver. The slots, the elements that carry the slot attribute and the ids of the content are read from the content's start tags, never from its text or its comments. @throws Naming everything that is wrong with the diagrams of the page at once. @example await renderWikiDiagrams(page, resolveReference) */
export async function renderWikiDiagrams(page, resolveReference) {
  const diagrams = page.diagrams ?? [];
  if (!Array.isArray(diagrams) || diagrams.length > LIMITS.diagrams) throw new Error('A Wiki page supports at most 24 diagrams.');
  const { ids: slots, hasCommentedSlot, attributeCount } = figureSlotsOf(page.contentHtml, DIAGRAM_SLOT);
  // A commented slot would hide its generated figure from the learner, also in a comment that never ends.
  if (hasCommentedSlot) throw new Error('Diagram figure slots must not be inside HTML comments.');
  // Everything is told at once, each with its diagram.
  const { drawable, problems } = drawableIn(diagrams), rendered = new Map(), hasOtherCount = attributeCount !== slots.length || slots.length !== diagrams.length;
  if (hasOtherCount) problems.push('Every diagram needs exactly one empty figure slot.');
  // An id that is refused cannot match its slot either, so that is told once the records have their form.
  else if (!problems.length) problems.push(...slotProblemsOf(diagrams, slots, page.contentHtml));
  for (const record of drawable) rendered.set(record.id, await figureOf(record, { language: page.language, resolveReference, problems }));
  if (problems.length) throw new Error([...new Set(problems)].join('\n  '));
  return withFilledSlots(page.contentHtml, DIAGRAM_SLOT, rendered);
}
