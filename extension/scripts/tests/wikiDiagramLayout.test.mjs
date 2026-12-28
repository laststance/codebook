import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'

import { renderWikiDiagrams } from '../../skills/codebook/render-wiki-diagrams.mjs'
import { pageOf } from '../../skills/codebook/wiki-draft.mjs'

import { CITED_LINE, flowRecord } from './utils/smallWiki.mjs'

/**
 * Draws one diagram record as a Wiki page holds it.
 * Called by every test below.
 * @param record - The diagram record.
 * @returns The figure's HTML.
 * @example await figureOf(flowRecord('save', nodes, arrows))
 */
const figureOf = (record) =>
  renderWikiDiagrams(
    {
      contentHtml: `<figure data-codebook-diagram="${record.id}"></figure>`,
      diagrams: [record],
    },
    async () => '<a href="#">cache.ts:1</a>',
  )

/** The box of a rectangle in the SVG. */
const boxIn = (markup) => {
  const [x, y, width, height] =
    /<rect x="([^"]+)" y="([^"]+)" width="([^"]+)" height="([^"]+)"/
      .exec(markup)
      .slice(1)
      .map(Number)
  return { left: x, top: y, right: x + width, bottom: y + height }
}
/** The lines of text of a node or an arrow, as they stand below each other. */
const linesIn = (markup) =>
  [...markup.matchAll(/<tspan[^>]*>([^<]*)<\/tspan>/g)].map(([, line]) => line)

/**
 * Reads a drawing back from its HTML, as a browser gets it.
 * Called by the tests below, which measure in it.
 * @param html - The figure's HTML.
 * @returns `width` and `height` of the drawing; `nodes` by id with their `box` and `lines`; `arrows` by id with `from`, `to`, the `corners` they pass from their start to their head, the `label`'s box and its `lines`.
 */
function drawingIn(html) {
  const [, width, height] =
    /<svg [^>]*?width="([\d.]+)" height="([\d.]+)"/.exec(html)
  const nodes = new Map(
    [...html.matchAll(/<g data-node-id="([^"]+)">.*?<\/g>/gs)].map(
      ([markup, id]) => [id, { box: boxIn(markup), lines: linesIn(markup) }],
    ),
  )
  const arrows = new Map(
    [
      ...html.matchAll(
        /<g data-edge-id="([^"]+)" data-from="([^"]+)" data-to="([^"]+)".*?<path d="([^"]+)".*?<\/g>/gs,
      ),
    ].map(([markup, id, from, to, path]) => [
      id,
      {
        from,
        to,
        // A turn is drawn as a curve around its corner: M start, Q corner …, L end.
        corners: [
          ...path.matchAll(/^M(\S+) (\S+)|Q(\S+) (\S+)|L(\S+) (\S+)$/g),
        ].map((match) =>
          match
            .slice(1)
            .filter((value) => value !== undefined)
            .map(Number),
        ),
        label: boxIn(markup),
        lines: linesIn(markup),
      },
    ]),
  )
  return { width: Number(width), height: Number(height), nodes, arrows }
}

/** Whether two boxes cover a common area. */
const doMeet = (first, second) =>
  first.left < second.right &&
  second.left < first.right &&
  first.top < second.bottom &&
  second.top < first.bottom
/** Whether a straight piece of an arrow runs through a box; touching its edge does not count. */
const doesPass = ([start, end], box) =>
  doMeet(
    {
      left: Math.min(start[0], end[0]) - 0.5,
      right: Math.max(start[0], end[0]) + 0.5,
      top: Math.min(start[1], end[1]) - 0.5,
      bottom: Math.max(start[1], end[1]) + 0.5,
    },
    {
      left: box.left + 1,
      right: box.right - 1,
      top: box.top + 1,
      bottom: box.bottom - 1,
    },
  )
/** The straight pieces of an arrow. */
const piecesOf = ({ corners }) =>
  corners.slice(1).map((corner, index) => [corners[index], corner])

/**
 * Names everything in a drawing that would make a reader stop: a label on another label or a box, an arrow through a box or through a label of another arrow, an arrow that does not run through its own label, and what stands outside the drawing.
 * Called by the tests of the shapes.
 */
function faultsIn({ width, height, nodes, arrows }) {
  const boxes = [
    ...[...nodes].map(([id, { box }]) => [`node ${id}`, box]),
    ...[...arrows].map(([id, { label }]) => [`label ${id}`, label]),
  ]
  const covered = boxes.flatMap(([name, box], index) =>
    boxes
      .slice(index + 1)
      .filter(([, other]) => doMeet(box, other))
      .map(([other]) => `${name} × ${other}`),
  )
  const crossed = [...arrows].flatMap(([id, arrow]) =>
    boxes
      .filter(
        ([name, box]) =>
          name !== `label ${id}` &&
          piecesOf(arrow).some((piece) => doesPass(piece, box)),
      )
      .map(([name]) => `arrow ${id} through ${name}`),
  )
  // The label of an arrow of a node to itself stands beside its loop.
  const lost = [...arrows]
    .filter(
      ([, arrow]) =>
        arrow.from !== arrow.to &&
        !piecesOf(arrow).some((piece) => doesPass(piece, arrow.label)),
    )
    .map(([id]) => `label ${id} beside its arrow`)
  const outside = boxes
    .filter(
      ([, box]) =>
        box.left < 0 || box.top < 0 || box.right > width || box.bottom > height,
    )
    .map(([name]) => `${name} outside`)
  return [...covered, ...crossed, ...lost, ...outside]
}

/** The flows an AI may describe, each of an invented program: a name, the parts, and the arrows with their labels and conditions. */
const SHAPES = [
  [
    'a straight path',
    ['form', 'check', 'store', 'file'],
    [
      ['form', 'check', 'hands over the text'],
      ['check', 'store', 'asks to keep it'],
      ['store', 'file', 'writes the file'],
    ],
  ],
  [
    'a decision with three answers',
    ['classify', 'inbox', 'junk', 'nothing'],
    [
      ['classify', 'inbox', 'delivers it', 'the sender is known'],
      ['classify', 'junk', 'puts it aside', 'five points or more'],
      ['classify', 'nothing', 'drops it', 'the sender is on the block list'],
    ],
  ],
  [
    'a decision with six answers',
    ['press', 'up', 'down', 'open', 'close', 'search', 'insertCharacter'],
    [
      ['press', 'up', 'goes up', 'ArrowUp'],
      ['press', 'down', 'goes down', 'ArrowDown'],
      ['press', 'open', 'opens it', 'Enter'],
      ['press', 'close', 'closes it', 'Escape'],
      ['press', 'search', 'puts the focus there', '/ outside a text field'],
      ['press', 'insertCharacter', 'types it', 'any other key'],
    ],
  ],
  [
    'branches that meet again',
    ['upload', 'shrink', 'convert', 'store', 'address'],
    [
      ['upload', 'shrink', 'makes it smaller', 'wider than 2000 px'],
      ['upload', 'convert', 'converts it', 'the format is BMP or TIFF'],
      ['upload', 'store', 'takes it as it is', 'otherwise'],
      ['shrink', 'store', 'the smaller picture'],
      ['convert', 'store', 'the WebP picture'],
      ['store', 'address', 'builds the address'],
    ],
  ],
  [
    'loops that lead back',
    ['take', 'send', 'sent', 'wait', 'failed'],
    [
      ['take', 'send', 'hands over the mail'],
      ['send', 'sent', 'notes the time', 'the server took it'],
      ['send', 'wait', 'tries again later', 'the server is busy'],
      ['wait', 'send', 'the next try', 'fewer than five tries'],
      ['wait', 'failed', 'gives up', 'the fifth try failed'],
      ['sent', 'take', 'goes on with the next one'],
    ],
  ],
  [
    'five parts that lead to one',
    ['login', 'payment', 'picture', 'cleanup', 'health', 'auditLog'],
    [
      ['login', 'auditLog', 'who signed in'],
      ['payment', 'auditLog', 'what was paid'],
      ['picture', 'auditLog', 'the size of the file'],
      ['cleanup', 'auditLog', 'how many rows it removed'],
      ['health', 'auditLog', 'only failures', 'the check failed'],
    ],
  ],
  [
    'two starts and a decision',
    ['button', 'timer', 'save', 'compare', 'write', 'nothing'],
    [
      ['button', 'save', 'at once'],
      ['timer', 'save', 'every 30 seconds'],
      ['save', 'compare', 'looks at the last text'],
      ['compare', 'write', 'keeps it', 'the text differs'],
      ['compare', 'nothing', 'ends', 'the text is the same'],
    ],
  ],
  [
    'arrows that skip steps',
    ['read', 'merge', 'validate', 'freeze'],
    [
      ['read', 'merge', 'the user file'],
      ['merge', 'validate', 'the merged object'],
      ['validate', 'freeze', 'the valid object'],
      ['read', 'validate', 'nothing to merge', 'the file is empty'],
      ['read', 'freeze', 'the stored object', 'it was read before'],
      ['merge', 'freeze', 'goes past the check', 'in production'],
    ],
  ],
  [
    'several arrows between two parts, in both directions',
    ['editor', 'speller'],
    [
      ['editor', 'speller', 'the changed paragraph'],
      ['speller', 'editor', 'the wrong words'],
      ['editor', 'speller', 'stops the check', 'the reader types again'],
    ],
  ],
  [
    'three parts that each lead to three others',
    ['order', 'admin', 'import', 'orders', 'customers', 'stock'],
    [
      ['order', 'orders', 'adds a row'],
      ['order', 'customers', 'adds a row'],
      ['order', 'stock', 'takes from it'],
      ['admin', 'orders', 'changes a row'],
      ['admin', 'customers', 'changes a row'],
      ['admin', 'stock', 'counts again'],
      ['import', 'orders', 'adds rows'],
      ['import', 'customers', 'adds rows'],
      ['import', 'stock', 'fills it'],
    ],
  ],
  [
    'a part that calls itself twice',
    ['walk', 'files', 'names'],
    [
      ['walk', 'files', 'reads one level'],
      ['files', 'files', 'reads the folder in it', 'an entry is a folder'],
      ['files', 'files', 'follows it once', 'an entry is a link'],
      ['files', 'names', 'adds the name', 'an entry is a file'],
    ],
  ],
  ['a single part', ['startServer'], []],
]

// Value: protects=a reader sees at a look which arrow a label names and where each arrow leads, whatever flow an AI describes; fails_when=a label covers another label or a box, an arrow runs through a box or another arrow's label, or the drawing is wider than an article in a window of 800 or 1100 px; why_new=the first Wiki of an unseen repository had all four; seam=the record names no rows and columns; no_claim=how a browser paints it (wiki-reader-dom-qa.mjs looks at that)
for (const [shape, names, arrows] of SHAPES)
  test(`${shape}: every label stands on its own arrow, clear of all others, and the drawing fits a narrow article`, async () => {
    // Arrange
    const record = flowRecord(
      'shape',
      names.map((name) => [name]),
      arrows,
    )

    // Act
    const drawing = drawingIn(await figureOf(record))

    // Assert
    assert.deepEqual([...drawing.nodes.keys()], names)
    assert.equal(drawing.arrows.size, arrows.length)
    assert.deepEqual(faultsIn(drawing), [])
    assert.ok(drawing.width <= 546, `the drawing is ${drawing.width} px wide`)
  })

// Value: protects=a reader follows a flow from its start to its end in one direction; fails_when=a part stands above one that leads to it, or siblings stand in different rows; seam=none; no_claim=flows whose rows are broken because they are too wide
test('the answers of a decision stand beside each other below it, and the part they meet in below them', async () => {
  // Arrange: the record names the parts in another order than the flow has.
  const record = flowRecord(
    'order',
    [['indexed'], ['stored'], ['small'], ['large'], ['measured'], ['received']],
    [
      ['received', 'measured', 'counts its bytes'],
      ['measured', 'large', 'splits it', 'over 1 MB'],
      ['measured', 'small', 'keeps it whole', 'up to 1 MB'],
      ['large', 'stored', 'its parts'],
      ['small', 'stored', 'the file'],
      ['stored', 'indexed', 'its name'],
    ],
  )

  // Act
  const { nodes } = drawingIn(await figureOf(record))
  const box = (name) => nodes.get(name).box

  // Assert
  assert.ok(box('received').bottom < box('measured').top)
  assert.ok(box('measured').bottom < box('large').top)
  assert.equal(box('large').top, box('small').top)
  assert.ok(box('large').bottom < box('stored').top)
  assert.ok(box('stored').bottom < box('indexed').top)
  // The question and the meeting point stand between the two answers.
  const middleOf = ({ left, right }) => (left + right) / 2
  assert.equal(middleOf(box('measured')), middleOf(box('stored')))
  assert.ok(middleOf(box('small')) < middleOf(box('measured')))
  assert.ok(middleOf(box('measured')) < middleOf(box('large')))
})

// Value: protects=a reader sees a loop as a way back; fails_when=the arrow back is drawn like a step forward, or the part it returns to is moved below the one it comes from; seam=none; no_claim=nothing
test('an arrow that leads back runs upwards beside the way down and ends at the part it returns to', async () => {
  // Arrange
  const record = flowRecord(
    'retry',
    [['send'], ['wait']],
    [
      ['send', 'wait', 'tries later', 'the server is busy'],
      ['wait', 'send', 'the next try'],
    ],
  )

  // Act
  const { nodes, arrows } = drawingIn(await figureOf(record))
  const [start, end] = [
    arrows.get('arrow-2').corners[0],
    arrows.get('arrow-2').corners.at(-1),
  ]

  // Assert
  assert.equal(start[1], nodes.get('wait').box.top)
  assert.equal(end[1], nodes.get('send').box.bottom)
  // It arrives beside the point where the way down leaves, so the two do not read as one arrow with two heads.
  assert.equal(end[0] - arrows.get('arrow-1').corners[0][0], 18)
})

// Value: protects=a straight path reads as one line, from left to right while an article has room for it and from top to bottom when it has not; fails_when=boxes and labels of different sizes shift the arrow between them, or a long path is drawn wider than the article; seam=none; no_claim=nothing
for (const [length, names, axis, direction] of [
  ['short', ['a', 'readFile', 'ok'], 1, 'from left to right'],
  [
    'long',
    ['a', 'loadConfiguration', 'ok', 'checkEveryValue', 'x', 'freeze'],
    0,
    'from top to bottom',
  ],
])
  test(`a ${length} path without a branch is one straight line ${direction}`, async () => {
    // Arrange
    const record = flowRecord(
      'path',
      names.map((name) => [name]),
      names
        .slice(1)
        .map((name, index) => [names[index], name, 'hands the text on']),
    )

    // Act
    const { arrows } = drawingIn(await figureOf(record))
    const corners = [...arrows.values()].flatMap((arrow) => arrow.corners)

    // Assert: every start and every head has the same place across the path, and they follow each other along it.
    assert.equal(corners.length, (names.length - 1) * 2)
    assert.equal(new Set(corners.map((corner) => corner[axis])).size, 1)
    const along = corners.map((corner) => corner[1 - axis])
    assert.deepEqual(
      along,
      [...along].sort((first, second) => first - second),
    )
  })

// Value: protects=a Wiki written before the publisher laid flows out itself is still drawn on its next update, and well; fails_when=a record with rows and columns is refused, two parts in one cell included, or its grid leads an arrow through a box again; why_new=an AI cannot see what its grid looks like; seam=none; no_claim=that the drawing looks as it did before
test('rows and columns of an older record only say what stands beside what', async () => {
  // Arrange: in this grid the arrow from map to actions runs through state, and two parts share a cell.
  const record = flowRecord(
    'types',
    [
      ['map', 0, 0],
      ['state', 0, 2],
      ['actions', 0, 1],
      ['result', 7, 0],
      ['reset', 7, 0],
    ],
    [
      ['map', 'state', 'gives the state'],
      ['map', 'actions', 'gives the actions'],
      ['state', 'result', 'is read'],
      ['actions', 'reset', 'start again'],
    ],
  )

  // Act
  const drawing = drawingIn(await figureOf(record))

  // Assert
  assert.deepEqual(faultsIn(drawing), [])
  // The hint is kept: actions has the smaller column, so it stands before state, although the record names state first.
  const placeOf = (name) => {
    const { left, top } = drawing.nodes.get(name).box
    return left + top
  }
  assert.ok(placeOf('actions') < placeOf('state'))
})

// Value: protects=a Japanese page does not say "When" before a condition, and a condition is still told from what happens; fails_when=an English word is added to a condition in the drawing, its accessible name or the list below it; why_new=seen in the first Wiki of an unseen repository; seam=none; no_claim=nothing
test('a condition stands in square brackets before what happens, without a word of another language', async () => {
  // Arrange
  const record = flowRecord(
    'branch',
    [['read'], ['stop']],
    [['read', 'stop', '読み終える', '行が残っていない']],
  )

  // Act
  const html = await figureOf(record)

  // Assert
  assert.deepEqual(drawingIn(html).arrows.get('arrow-1').lines, [
    '[行が残っていない]',
    '読み終える',
  ])
  assert.match(html, /aria-label="\[行が残っていない\] 読み終える"/)
  assert.match(
    html,
    /<strong>read → stop: \[行が残っていない\] 読み終える<\/strong>/,
  )
  assert.doesNotMatch(html, /when/i)
})

/** The lines a text takes in a box of a flow. */
const boxLinesOf = async (label) => {
  const record = flowRecord('text', [['only']], [])
  record.nodes[0].label = label
  return drawingIn(await figureOf(record)).nodes.get('only').lines
}

// Value: protects=a reader reads whole words; fails_when=a line breaks inside a word ("stat/ic"), before a closing mark or a particle, or inside a part of an identifier although it fits; why_new=seen in the first Wiki of an unseen repository; seam=none; no_claim=that every line is as long as it could be
for (const [what, label, lines] of [
  [
    'words between spaces',
    'the merged configuration with every default',
    ['the merged ', 'configuration with ', 'every default'],
  ],
  [
    'Japanese between its phrases, a word of another script whole',
    '関数・トレイト・static・型エイリアスを葉にする',
    ['関数・トレイト・static・', '型エイリアスを葉にする'],
  ],
  [
    'an identifier at its joints and capital letters',
    'NoteRepository::createWithDefaultsAndLimits',
    ['NoteRepository::create', 'WithDefaultsAndLimits'],
  ],
  [
    'a word without any joint between its letters, none of them lost',
    'a'.repeat(40),
    ['a'.repeat(20), 'a'.repeat(20)],
  ],
])
  test(`a long text breaks ${what}`, async () => {
    // Act / Assert
    assert.deepEqual(await boxLinesOf(label), lines)
  })

// Value: protects=boxes are as large as what they say, so a short name takes no room from the others; fails_when=every box gets one fixed width again; seam=none; no_claim=the width of a letter in the reader's font
test('a box is as wide as its text needs', async () => {
  // Arrange
  const record = flowRecord('sizes', [['id'], ['NoteRepositoryFactory']], [])

  // Act
  const { nodes } = drawingIn(await figureOf(record))
  const widthOf = (name) => nodes.get(name).box.right - nodes.get(name).box.left

  // Assert
  assert.ok(widthOf('id') < 40, `${widthOf('id')} px`)
  assert.ok(widthOf('NoteRepositoryFactory') > 140)
})

// Value: protects=a truly large flow stays readable: it scrolls instead of shrinking or losing a part; fails_when=a drawing that does not fit is scaled down, cut, or loses an arrow; seam=none; no_claim=how the page shows that it goes on (wiki-reader-dom-qa.mjs looks at that)
test('a flow with more arrows beside each other than an article is wide keeps every part and its text size', async () => {
  // Arrange: four parts that each lead to every one of six.
  const starts = ['north', 'east', 'south', 'west']
  const ends = ['one', 'two', 'three', 'four', 'five', 'six']
  const record = flowRecord(
    'large',
    [...starts, ...ends].map((name) => [name]),
    starts.flatMap((from) =>
      ends.map((to) => [from, to, 'sends the numbers', 'they have changed']),
    ),
  )

  // Act
  const html = await figureOf(record)
  const drawing = drawingIn(html)

  // Assert
  assert.equal(drawing.nodes.size, 10)
  assert.equal(drawing.arrows.size, 24)
  assert.deepEqual(faultsIn(drawing), [])
  assert.deepEqual(
    [...new Set(html.match(/font-size="[^"]+"/g))],
    ['font-size="13"'],
  )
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

// Value: protects=a learner sees every participant of a sequence diagram at once, which the skill asks for where parts talk to each other; fails_when=the participants keep a fixed distance, so that four are wider than the article, two names or two labels cover each other, or a label covers the line of a participant it is not between; seam=none; no_claim=more participants, which scroll
for (const names of [
  ['Form', 'Server', 'Database'],
  ['Form', 'Server', 'Session', 'Database'],
  ['Form', 'Server', 'Session', 'Cache', 'Database'],
])
  test(`a sequence of ${names.length} participants fits a narrow article, each message's label between the two it joins`, async () => {
    // Arrange / Act
    const { nodes, arrows, width } = drawingIn(
      await figureOf(sequenceRecord(names)),
    )
    const lineOf = (name) => {
      const { left, right } = nodes.get(name).box
      return (left + right) / 2
    }

    // Assert
    assert.ok(width <= 546, `the drawing is ${width} px wide`)
    const boxes = [
      ...[...nodes.values()].map(({ box }) => box),
      ...[...arrows.values()].map(({ label }) => label),
    ]
    assert.ok(
      boxes.every((box, index) =>
        boxes.slice(index + 1).every((other) => !doMeet(box, other)),
      ),
    )
    names.slice(1).forEach((name, index) => {
      const { label } = arrows.get(`message-${index + 1}`)
      assert.ok(label.left > lineOf(names[index]))
      assert.ok(label.right < lineOf(name))
    })
  })

// Value: protects=a learner reads the names of many participants and what the last one tells itself; fails_when=eight names overlap or break inside a word, or the drawing ends before the loop of the last participant or its label does; seam=none; no_claim=that eight fit without scrolling
test('eight participants keep their names apart and whole, and the drawing holds the loop at its right edge with its label', async () => {
  // Arrange
  const names = [
    'Browser',
    'EdgeProxy',
    'AuthorizationService',
    'NotesController',
    'NoteRepository',
    'Database',
    'MailQueue',
    'AuditLog',
  ]
  const record = sequenceRecord(names)
  record.edges.push({
    ...record.edges[0],
    id: 'loop',
    from: 'AuditLog',
    to: 'AuditLog',
    label: 'removes entries older than a year',
  })

  // Act
  const { nodes, arrows, width } = drawingIn(await figureOf(record))
  const loop = arrows.get('loop')

  // Assert
  assert.deepEqual(nodes.get('AuthorizationService').lines, [
    'Authorization',
    'Service',
  ])
  names.slice(1).forEach((name, index) => {
    assert.ok(nodes.get(names[index]).box.right < nodes.get(name).box.left)
  })
  assert.equal(loop.corners.length, 4)
  assert.equal(loop.lines.join(''), 'removes entries older than a year')
  assert.ok(Math.max(...loop.corners.map(([x]) => x)) < loop.label.left)
  assert.ok(loop.label.right <= width)
})

// Value: protects=a chat that copies the sequence example of the skill writes a record the publisher draws; fails_when=the example in references/explainer-patterns.md misses a field, names an unknown node or a kind the renderer refuses; why_new=a chat drew only the kind whose fields it had at hand; seam=the citations are answered without a source file; no_claim=that a chat reads it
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

  // An invented source that holds the words of each citation, on the line that it names or on the next one.
  const linesByPath = new Map()
  for (const { path, line, has } of [
    ...example.nodes,
    ...example.edges,
  ].flatMap((item) => item.sources)) {
    const lines = linesByPath.get(path) ?? []
    lines[(line ?? lines.length + 1) - 1] = has
    linesByPath.set(path, lines)
  }
  const sourceOf = (path) => {
    const raw = Array.from(linesByPath.get(path), (text) => text ?? '')
    return { raw, shown: raw }
  }
  const problems = []

  // Act: Codebook quotes the lines, then draws.
  const { diagrams } = pageOf(
    {
      path: 'index.html',
      contentHtml: '<h2>One</h2>',
      figures: { diagrams: [example] },
    },
    {
      has: (path) => linesByPath.has(path),
      sourceOf,
      addressOf: () => '',
      textOf: (html) => html,
      problems,
    },
  )
  const html = await figureOf(diagrams[0])

  // Assert
  assert.deepEqual(problems, [])
  assert.match(html, />asks for the weather<\/tspan>/)
  assert.match(html, />\[no answer within/)
})
