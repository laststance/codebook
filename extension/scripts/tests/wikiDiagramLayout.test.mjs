import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'

import { renderWikiDiagrams } from '../../skills/codebook/render-wiki-diagrams.mjs'

import { CITED_LINE, flowRecord } from './utils/smallWiki.mjs'

/**
 * Draws one diagram record as a Wiki page holds it.
 * Called by every test below.
 * @param record - The diagram record.
 * @returns The figure's HTML.
 * @example await drawingOf(flowRecord('save', nodes, arrows))
 */
const drawingOf = (record) =>
  renderWikiDiagrams(
    {
      contentHtml: `<figure data-codebook-diagram="${record.id}"></figure>`,
      diagrams: [record],
    },
    async () => '<a href="#">cache.ts:1</a>',
  )

/** The width of a drawing in pixels. @example widthOf(html) // => 728 */
const widthOf = (html) => Number(/<svg [^>]*?width="([\d.]+)"/.exec(html)[1])

/** The boxes of a drawing's nodes and of its arrows' labels, by the id of the node or the arrow. */
function boxesOf(html) {
  const read = (pattern) =>
    new Map(
      [...html.matchAll(pattern)].map(([, id, x, y, width, height]) => [
        id,
        {
          left: Number(x),
          right: Number(x) + Number(width),
          top: Number(y),
          bottom: Number(y) + Number(height),
        },
      ]),
    )
  return {
    nodes: read(
      /<g data-node-id="([^"]+)"><rect x="([\d.-]+)" y="([\d.-]+)" width="([\d.]+)" height="([\d.]+)"/g,
    ),
    labels: read(
      /<g data-edge-id="([^"]+)"[^>]*><path [^>]*><rect x="([\d.-]+)" y="([\d.-]+)" width="([\d.]+)" height="([\d.]+)"/g,
    ),
  }
}

/** The names of the pairs of boxes in a drawing that cover a common area. */
function meetingBoxesOf(html) {
  const { nodes, labels } = boxesOf(html)
  const boxes = [...nodes, ...labels]
  return boxes.flatMap(([id, box], index) =>
    boxes
      .slice(index + 1)
      .filter(
        ([, other]) =>
          box.left < other.right &&
          other.left < box.right &&
          box.top < other.bottom &&
          other.top < box.bottom,
      )
      .map(([otherId]) => `${id} × ${otherId}`),
  )
}

/** The four points of an arrow's curve: its start, two that bend it, its end. */
const curveOf = (html, id) =>
  new RegExp(`<g data-edge-id="${id}"[^>]*><path d="M([^"]+)"`)
    .exec(html)[1]
    .replace('C', '')
    .split(' ')
    .map(Number)

/** The nodes an arrow passes behind although it neither leaves nor reaches them. */
function nodesBehind(html, id) {
  const [x0, y0, x1, y1, x2, y2, x3, y3] = curveOf(html, id)
  const [, from, to] = new RegExp(
    `data-edge-id="${id}" data-from="([^"]+)" data-to="([^"]+)"`,
  ).exec(html)
  const points = Array.from({ length: 99 }, (_unused, index) => {
    const step = (index + 1) / 100
    const back = 1 - step
    const at = (start, first, second, end) =>
      back ** 3 * start +
      3 * step * back ** 2 * first +
      3 * step ** 2 * back * second +
      step ** 3 * end
    return [at(x0, x1, x2, x3), at(y0, y1, y2, y3)]
  })
  return [...boxesOf(html).nodes]
    .filter(([name]) => name !== from && name !== to)
    .filter(([, box]) =>
      points.some(
        ([x, y]) =>
          x > box.left && x < box.right && y > box.top && y < box.bottom,
      ),
    )
    .map(([name]) => name)
}

// Value: protects=a learner who reads a Wiki in a window of 1300 px sees the whole flow without a scroll bar; fails_when=a flow of three columns keeps its full spacing (1192 px), or its labels or nodes cover each other once the columns stand closer; why_new=Cycle 0210: all 30 figures of a measured Wiki stood in three columns, the third one outside the article; seam=none; no_claim=how a browser paints it (wiki-reader-dom-qa.mjs measures that)
test('a flow of four nodes in three columns fits the article of a 1300 px window, with no label on a node or another label', async () => {
  // Arrange
  const record = flowRecord(
    'request',
    [
      ['page', 0, 0],
      ['client', 0, 1],
      ['cache', 0, 2],
      ['screen', 1, 0],
    ],
    [
      ['page', 'client', 'asks for the list'],
      ['client', 'cache', 'reads the entry'],
      ['cache', 'screen', 'shows the stored value'],
    ],
  )

  // Act
  const html = await drawingOf(record)

  // Assert
  assert.equal(widthOf(html), 728)
  assert.deepEqual(
    [...boxesOf(html).nodes.keys()],
    ['page', 'client', 'cache', 'screen'],
  )
  assert.deepEqual([...boxesOf(html).labels.keys()].sort(), [
    'arrow-1',
    'arrow-2',
    'arrow-3',
  ])
  assert.deepEqual(meetingBoxesOf(html), [])
})

// Value: protects=the reader sees every relationship of the record and no other: an arrow that passes behind a node reads as one arrow into it and one out of it; fails_when=the arrow from map to actions runs through state, as the record's own row lays it; why_new=Cycle 0210: three of the 30 figures of a measured Wiki told such a relationship; seam=none; no_claim=diagrams whose arrows no arrangement of the renderer frees
test('a flow whose own grid leads an arrow behind a node is laid out so that the arrow meets no other node', async () => {
  // Arrange: the arrow from map to actions would run through state, which stands between them.
  const record = flowRecord(
    'types',
    [
      ['map', 0, 0],
      ['state', 0, 1],
      ['actions', 0, 2],
      ['result', 1, 0],
    ],
    [
      ['map', 'state', 'gives the state'],
      ['map', 'actions', 'gives the actions'],
      ['state', 'result', 'is read'],
      ['actions', 'result', 'are accepted'],
    ],
  )

  // Act
  const html = await drawingOf(record)

  // Assert
  assert.deepEqual(
    ['arrow-1', 'arrow-2', 'arrow-3', 'arrow-4'].flatMap((id) =>
      nodesBehind(html, id),
    ),
    [],
  )
  assert.deepEqual(meetingBoxesOf(html), [])
  assert.ok(widthOf(html) <= 728, `the drawing is ${widthOf(html)} px wide`)
})

// Value: protects=a learner reads a flow that skips a step as two ways, also when it is narrow enough already; fails_when=a column of three nodes keeps the arrow from the first to the last one behind the second; why_new=Cycle 0210; seam=none; no_claim=the drawing's other geometry
test('an arrow that skips the middle node of a column goes around it', async () => {
  // Arrange
  const record = flowRecord(
    'skip',
    [
      ['read', 0, 0],
      ['parse', 1, 0],
      ['answer', 2, 0],
    ],
    [
      ['read', 'parse', 'hands the text on'],
      ['parse', 'answer', 'gives the value'],
      ['read', 'answer', 'gives the stored value', 'it was read before'],
    ],
  )

  // Act
  const html = await drawingOf(record)

  // Assert
  assert.deepEqual(nodesBehind(html, 'arrow-3'), [])
  assert.deepEqual(meetingBoxesOf(html), [])
})

// Value: protects=a flow a chat lays into one long row stays readable in the article; fails_when=seven steps in a row are drawn 3048 px wide, or the text of the drawing gets smaller to fit; why_new=Cycle 0210; seam=none; no_claim=which arrangement is chosen
test('seven steps that the record puts into one row fit the article at the same text size', async () => {
  // Arrange
  const names = ['open', 'read', 'parse', 'check', 'merge', 'write', 'close']
  const record = flowRecord(
    'steps',
    names.map((name, index) => [name, 0, index]),
    names
      .slice(1)
      .map((name, index) => [names[index], name, 'hands the file on']),
  )

  // Act
  const html = await drawingOf(record)

  // Assert
  assert.ok(widthOf(html) <= 728, `the drawing is ${widthOf(html)} px wide`)
  assert.deepEqual(
    [...new Set(html.match(/font-size="\d+"/g))],
    ['font-size="13"'],
  )
  assert.deepEqual(meetingBoxesOf(html), [])
})

// Value: protects=a published Wiki whose flows fit already looks the same after an update; fails_when=a flow of two columns moves its nodes or its columns; why_new=Cycle 0210 lays other flows out anew; seam=positions hard-coded from the renderer before this change; no_claim=the shape of its arrows
test('a flow of two columns keeps the places of its nodes', async () => {
  // Arrange
  const record = flowRecord(
    'pair',
    [
      ['form', 0, 0],
      ['store', 0, 1],
      ['list', 1, 1],
    ],
    [
      ['form', 'store', 'sends the text'],
      ['store', 'list', 'tells the list'],
    ],
  )

  // Act
  const { nodes } = boxesOf(await drawingOf(record))

  // Assert
  assert.deepEqual(
    [...nodes].map(([name, { left, top }]) => [name, left, top]),
    [
      ['form', 48, 65],
      ['store', 512, 65],
      ['list', 512, 227],
    ],
  )
})

// Value: protects=a reader tells which way an arrow points where one arrives at an edge and another leaves it; fails_when=both end at one point of the node, so they read as one arrow with two heads; why_new=Cycle 0210, seen in 5 of 30 measured figures; seam=none; no_claim=arrows inside one row
test('an arrow that arrives at a node and one that leaves the same edge keep apart', async () => {
  // Arrange
  const record = flowRecord(
    'answer',
    [
      ['page', 0, 0],
      ['server', 0, 1],
      ['cache', 1, 0],
    ],
    [
      ['page', 'server', 'asks'],
      ['server', 'cache', 'stores the answer'],
      ['cache', 'page', 'shows the value'],
    ],
  )

  // Act
  const html = await drawingOf(record)

  // Assert: arrow-2 arrives at the upper edge of cache, arrow-3 leaves it.
  const arrival = curveOf(html, 'arrow-2').at(-2)
  const departure = curveOf(html, 'arrow-3')[0]
  assert.equal(Math.abs(arrival - departure), 28)
})

/** A sequence of an invented project between the named participants, each asking the next one and the last one answering the first. */
const sequenceRecord = (names) => ({
  id: 'talk',
  title: 'Who asks whom',
  caption: 'Each one asks the next.',
  kind: 'sequence',
  nodes: names.map((name) => ({
    id: name,
    label: name,
    sources: [CITED_LINE],
  })),
  edges: [
    ...names.slice(1).map((name, index) => [names[index], name, 'call']),
    [names.at(-1), names[0], 'return'],
  ].map(([from, to, kind], index) => ({
    id: `message-${index + 1}`,
    from,
    to,
    label: 'sends the text of the note',
    kind,
    sources: [CITED_LINE],
  })),
})

// Value: protects=a learner sees every participant of a sequence diagram at once, which the skill asks for where parts talk to each other; fails_when=three or more participants keep 464 px between them (1196 px for three), or a label covers the line of a participant it is not between; why_new=Cycle 0210; seam=none; no_claim=more than six participants, which scroll
for (const names of [
  ['Form', 'Server', 'Database'],
  ['Form', 'Server', 'Session', 'Database'],
  ['Form', 'Server', 'Session', 'Cache', 'Database'],
  ['Form', 'Server', 'Session', 'Cache', 'Database', 'Mailer'],
])
  test(`a sequence of ${names.length} participants fits the article, each message's label between the two it joins`, async () => {
    // Arrange / Act
    const html = await drawingOf(sequenceRecord(names))
    const { nodes, labels } = boxesOf(html)
    const lineOf = (name) => (nodes.get(name).left + nodes.get(name).right) / 2

    // Assert
    assert.ok(widthOf(html) <= 728, `the drawing is ${widthOf(html)} px wide`)
    assert.deepEqual(meetingBoxesOf(html), [])
    names.slice(1).forEach((name, index) => {
      const label = labels.get(`message-${index + 1}`)
      // The opaque box behind a label may reach the two lines it stands between, by less than 3 px at the closest spacing.
      assert.ok(label.left > lineOf(names[index]) - 3)
      assert.ok(label.right < lineOf(name) + 3)
    })
  })

// Value: protects=a learner reads a message of the last participant to itself as one arrow; fails_when=the drawing ends before the loop does, so a line leads out of it and another one comes in; why_new=review of 0.2.198: from four participants on a label of up to nine letters ended the drawing 14 px too early; seam=none; no_claim=the shape of the loop
for (const names of [
  ['Form', 'Server', 'Database'],
  ['Form', 'Server', 'Session', 'Database'],
  ['Form', 'Server', 'Session', 'Cache', 'Database', 'Mailer', 'Log'],
])
  test(`the drawing of ${names.length} participants holds the whole loop of a short message the last one sends itself`, async () => {
    // Arrange
    const record = sequenceRecord(names)
    record.edges.push({
      ...record.edges[0],
      id: 'loop',
      from: names.at(-1),
      to: names.at(-1),
      label: 'save()',
    })

    // Act
    const html = await drawingOf(record)
    const [, start, reach] =
      /<g data-edge-id="loop"[^>]*><path d="M([\d.]+) [\d.]+ h(\d+) /.exec(html)

    // Assert
    assert.ok(
      Number(start) + Number(reach) < widthOf(html),
      `the loop reaches ${Number(start) + Number(reach)} px, the drawing ${widthOf(html)} px`,
    )
  })

// Value: protects=a chat that copies the sequence example of the skill writes a record the publisher draws; fails_when=the example in references/explainer-patterns.md misses a field, names an unknown node or a kind the renderer refuses; why_new=Cycle 0210 added the example, because a chat drew only the kind whose fields it had at hand; seam=the citations are answered without a source file; no_claim=that a chat reads it
test('the sequence example of the pattern reference is a record the publisher draws', async () => {
  // Arrange
  const reference = await readFile(
    new URL(
      '../../skills/codebook/references/explainer-patterns.md',
      import.meta.url,
    ),
    'utf8',
  )
  const example = JSON.parse(
    /## A sequence diagram[\s\S]*?```json\n([\s\S]*?)```/.exec(reference)[1],
  )

  // Act
  const html = await drawingOf(example)

  // Assert
  assert.match(html, />saveNote\(text\)<\/tspan>/)
  assert.match(html, />When the write fails<\/tspan>/)
})
