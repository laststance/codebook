import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'

import {
  chapterTreeDigestOf,
  prepareWikiStage,
  publishWiki,
} from '../../skills/codebook/publish-wiki.mjs'

import { flowRecord, inSmallProject } from './utils/smallWiki.mjs'

/** A flow of three steps in a row, each arrow with what `condition` answers for its place. */
const stepsRecord = (id, condition = () => undefined) =>
  flowRecord(
    id,
    [
      ['read', 0, 0],
      ['check', 0, 1],
      ['write', 0, 2],
    ],
    [
      ['read', 'check', 'hands on', condition(0)],
      ['check', 'write', 'hands on', condition(1)],
    ],
  )

/** A page with one paragraph and the given diagram. */
const pageOf = (path, diagram, paragraph) => ({
  path,
  title: `Page ${path}`,
  contentHtml: `<h2 id="top">Page ${path}</h2><p>${paragraph ?? `The page ${path} reads the limit.`}</p><figure data-codebook-diagram="${diagram.id}"></figure>`,
  diagrams: [diagram],
})

/**
 * Publishes the pages as an agent's command line does, without a digest, and answers what the publisher says, then publishes with the digest it named.
 * Called by the tests below.
 * @returns `lines`: the refusal without the chapter tree and its rules; `publishedFiles`: how many pages the second call published.
 */
async function lookOf(pages) {
  return inSmallProject(async (root, manifestOf) => {
    const paths = {
      projectRoot: root,
      outputDirectory: join(root, '.codebook/wiki'),
    }
    const { stage, manifest } = await prepareWikiStage(paths)
    const candidate = manifestOf(pages)
    await writeFile(manifest, JSON.stringify(candidate))
    const publish = (checkedTree) =>
      publishWiki({
        ...paths,
        stageDirectory: stage,
        requireCheckedTree: true,
        checkedTree,
      })
    const refusal = await publish().then(
      () => 'published',
      (error) => error.message,
    )
    const { publishedFiles } = await publish(chapterTreeDigestOf(candidate))
    const lines = refusal.split('\n')
    return {
      lines: lines.slice(
        lines.findIndex((line) => line.includes('the digest changes')) + 1,
      ),
      publishedFiles,
    }
  })
}

// Value: protects=a reader whose question asks for another figure than a row of boxes: the chat, which chose one kind for every page in its script, sees each such page with its figure while it still can change it; fails_when=the refusal names no page, names a flow with a branch, or the pages cannot be published as they are; why_new=Cycle 0210: 24 of 30 figures of a measured Wiki were rows of boxes without a branch; seam=none; no_claim=that a chat changes a figure
test('the check before a publish names every page whose flow diagram has no branch, asks for what answers its question soonest, and still publishes the pages as they are', async () => {
  // Arrange
  const pages = [
    pageOf('index.html', stepsRecord('one')),
    pageOf('two.html', stepsRecord('two')),
    pageOf('three.html', stepsRecord('three')),
    pageOf(
      'choice.html',
      stepsRecord('choice', (index) => (index === 1 ? 'it is new' : undefined)),
    ),
  ]

  // Act
  const { lines, publishedFiles } = await lookOf(pages)

  // Assert
  assert.deepEqual(lines.slice(0, 4), [
    'Then look at the figures as a reader does. A flow diagram answers which branch is taken and where it ends; these 3 pages draw one without a branch:',
    '  Page index.html (index.html): “The way of one”',
    '  Page two.html (two.html): “The way of two”',
    '  Page three.html (three.html): “The way of three”',
  ])
  assert.match(
    lines[4],
    /a sequence diagram; .*decision-table; .*code-step-tour; .*numbered-callouts\.$/,
  )
  assert.match(lines[5], /^- Keep a flow diagram that answers its question/)
  assert.match(
    lines.at(-1),
    /^When every child passes and you have looked at what is named above, publish again with --checked-tree [0-9a-f]{12}\.$/,
  )
  assert.equal(publishedFiles, 4)
})

// Value: protects=a chat that chose its figures by their questions is not asked again; fails_when=two rows of boxes, or a diagram of what holds what, bring up the question; why_new=Cycle 0210; seam=none; no_claim=whether those figures are the best ones
test('the check before a publish asks nothing about figures when two pages draw a row of boxes and the others a branch or what holds what', async () => {
  // Arrange
  const structure = stepsRecord('parts')
  structure.edges.forEach((edge) =>
    Object.assign(edge, { kind: 'containment' }),
  )
  const pages = [
    pageOf('index.html', stepsRecord('one')),
    pageOf('two.html', stepsRecord('two')),
    pageOf('parts.html', structure),
    pageOf(
      'choice.html',
      stepsRecord('choice', () => 'it is new'),
    ),
  ]

  // Act
  const { lines } = await lookOf(pages)

  // Assert
  assert.equal(lines.length, 1)
  assert.match(lines[0], /^When every child passes, publish again/)
})

// Value: protects=a reader who meets the same label at the start of every paragraph and reads it every time; fails_when=twelve paragraphs that start with one label bring up no line, or ordinary paragraphs do; why_new=Cycle 0210: all 180 paragraphs and captions of a measured Wiki started with “Source-derived”; seam=none; no_claim=labels in other places
test('the check before a publish names a label that most paragraphs start with, and none where the paragraphs differ', async () => {
  // Arrange
  const branch = (id) => stepsRecord(id, () => 'it is new')
  const pagesWith = (startOf, captionStart) =>
    ['index', 'a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j', 'k'].map(
      (name, index) =>
        pageOf(
          `${name}.html`,
          {
            ...branch(name),
            caption: `${captionStart} number ${index} decides alone here.`,
          },
          `${startOf(name)} The limit of ${name} is three.`,
        ),
    )

  // Act
  const labelled = await lookOf(
    pagesWith(() => '<strong>From source.</strong>', 'From source:'),
  )
  const plain = await lookOf(
    pagesWith((name) => `Call ${name} stops.`, 'The call'),
  )

  // Assert
  assert.equal(
    labelled.lines[0],
    '- 24 of 24 paragraphs and captions start with “From source”. A label that stands everywhere tells the reader nothing: take it out and start with the fact.',
  )
  assert.match(plain.lines[0], /^When every child passes, publish again/)
})

// Value: protects=the choice of figures at the one moment it can still be made: the last answer a chat reads before it writes its script asks for the plan; fails_when=the answer of a preparation loses the request, or puts the plan behind the script; why_new=Cycle 0210; seam=none; no_claim=that a chat follows it
test('the answer of a preparation asks for the plan of the pages before any script', async () => {
  await inSmallProject(async (root) => {
    // Arrange / Act
    const { planFirst, manifest } = await prepareWikiStage({
      projectRoot: root,
      outputDirectory: join(root, '.codebook/wiki'),
    })

    // Assert
    assert.equal(
      planFirst,
      'Before you write a page or a script that fills pages, write the plan of skill step 3: for each page its question, the lines that answer it, what answers it soonest, and its headings, each a fact. Then write the script from that plan.',
    )
    await assert.rejects(readFile(manifest, 'utf8'), { code: 'ENOENT' })
  })
})
