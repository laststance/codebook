import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { test } from 'node:test'

import {
  chapterTreeDigestOf,
  prepareWikiStage,
  publishWiki,
} from '../../skills/codebook/publish-wiki.mjs'
import { secondLookOf } from '../../skills/codebook/second-look.mjs'

import { inSmallProject } from './utils/smallWiki.mjs'

/** The files of an invented shop: a load that can fail, a check with two parts, a workflow, and a test. */
const FILES = {
  'src/seats.ts': [
    'export async function bookSeat(seat, guest) {',
    '  if (!seat || seat.isTaken) return undefined',
    '  try {',
    '    await store.write(seat, guest)',
    '  } catch (error) {',
    '    tell(guest)',
    '  }',
    '  return seat',
    '}',
    // Enough lines for the depth rules, which exempt a repository below 1,200.
    ...Array.from({ length: 1200 }, () => 'note()'),
  ],
  'src/waiting.ts': [
    'export function next(list) {',
    '  if (list.length === 0) return',
    '  return list[0]',
    '}',
  ],
  'test/seats.test.ts': ['test("a", () => {', '  if (slow) skip()', '})'],
  '.github/workflows/check.yml': [
    'on:',
    '  pull_request:',
    'jobs:',
    '  check:',
    '    needs: changes',
    '    if: needs.changes.outputs.src',
  ],
}

/** A link of an article to a line of the invented shop. */
const linkTo = (path, line) =>
  `<a href="vscode://laststance.codebook/source?root=/shop&amp;path=${encodeURIComponent(path)}&amp;line=${line}&amp;sha256=${'a'.repeat(64)}">${path}:${line}</a>`
/** A sentence long enough to tell something of one linked line. */
const SENTENCE =
  'Somebody else has the seat already, so the guest gets nothing and no booking is written.'

/**
 * Asks the second look about a Wiki of the invented shop.
 * Called by the tests below.
 * @param {string} article - The HTML of the page about the seats.
 * @param {{ leftOut?: object[], files?: string[], published?: { article: string, files: 'same' | 'changed' }, records?: object[], more?: object[] }} [wiki] - What else the manifest holds: its `leftOut`, the files it indexes, the published Wiki by its page's article and whether its files were the same, the page's figures, and further pages.
 * @returns {Promise<string[]>} The lines of the refusal; none when nothing is open.
 */
const lookAt = (
  article,
  { leftOut, files = Object.keys(FILES), published, records, more = [] } = {},
) =>
  inSmallProject(async (root, manifestOf) => {
    const texts = Object.fromEntries(
      files.map((path) => [path, `${FILES[path].join('\n')}\n`]),
    )
    for (const [path, text] of Object.entries(texts)) {
      await mkdir(dirname(join(root, path)), { recursive: true })
      await writeFile(join(root, path), text)
    }
    const manifest = manifestOf([
      {
        path: 'index.html',
        title: 'Booking a seat',
        contentHtml: article,
        ...(records ? { explainers: { version: 1, records } } : {}),
      },
      ...more,
    ])
    manifest.includedSources = Object.entries(texts).map(([path, text]) => ({
      path,
      sha256: createHash('sha256').update(text).digest('hex'),
    }))
    if (leftOut) manifest.leftOut = leftOut
    const outputDirectory = join(root, '.codebook/wiki')
    if (published) {
      await mkdir(outputDirectory, { recursive: true })
      await writeFile(
        join(outputDirectory, 'codebook-wiki.json'),
        JSON.stringify({
          ...manifestOf([
            {
              path: 'index.html',
              title: 'Booking a seat',
              contentHtml: published.article,
            },
            ...more,
          ]),
          includedSources:
            published.files === 'same'
              ? manifest.includedSources
              : manifest.includedSources.map(({ path }) => ({
                  path,
                  sha256: 'f'.repeat(64),
                })),
        }),
      )
    }
    return secondLookOf(manifest, { projectRoot: root, outputDirectory })
  })

// Value: protects=a reader who asks what decides, with all its parts, and who learns of a failure: a page that explains a function and links none of the lines where it decides is asked about each, with the code of the line, before the Wiki is out; fails_when=a condition, a caught failure or a rule of a workflow is not named, the file and function are missing, or a test's own condition is asked about; why_new=Cycle 0214: a measured Wiki of 72,000 characters linked 26 of 124 such lines, and half of its answers missed a step or a part of a condition; seam=none; no_claim=that the page says nothing of the place in other words
test('a page that explains a function is asked about each place where it decides and no page links the line', async () => {
  // Arrange
  const article = `<h2 id="top">A booking is written once</h2><p>${SENTENCE} ${linkTo('src/seats.ts', 4)}</p><p>${SENTENCE} ${linkTo('.github/workflows/check.yml', 4)}</p><p>${SENTENCE} ${linkTo('test/seats.test.ts', 1)}</p>`

  // Act
  const lines = await lookAt(article)

  // Assert
  assert.deepEqual(lines.slice(0, 4), [
    'Publication waits for a second look at the source; nothing was written. The pages explain files that decide something at 5 of 5 places looked at, and no page links these lines:',
    '  Booking a seat (index.html)',
    '    src/seats.ts, bookSeat: 2 if (!seat || seat.isTaken) return undefined · 5 } catch (error) {',
    '    .github/workflows/check.yml: 1 on: · 5 needs: changes · 6 if: needs.changes.outputs.src',
  ])
})

// Value: protects=a chat that has answered is not asked again, wherever a reader finds the answer: in an article, in a figure, or by a reason why no reader needs it; fails_when=a linked line, a figure's cited line, a line inside a condition of several lines or an entry of `leftOut` leaves the place open; why_new=Cycle 0214; seam=none; no_claim=that the sentence beside a link is right
test('a place is settled by a link beside its sentence, by a figure that cites the line, or by an entry of leftOut with its reason', async () => {
  // Arrange
  const article = `<h2 id="top">A booking is written once</h2><p>${SENTENCE} ${linkTo('src/seats.ts', 2)}</p>`
  const records = [
    {
      id: 'seat',
      kind: 'numbered-callouts',
      code: { path: 'src/seats.ts', line: 1, endLine: 9 },
      callouts: [{ line: 5, has: 'catch (error)', text: 'The guest is told.' }],
    },
  ]

  // Act
  const settled = {
    byLinkAndFigure: await lookAt(article, { records }),
    byReason: await lookAt(article, {
      leftOut: [
        {
          path: 'src/seats.ts',
          line: 5,
          reason: 'The page on messages tells what a guest reads.',
        },
      ],
    }),
  }

  // Assert
  assert.deepEqual(settled, { byLinkAndFigure: [], byReason: [] })
})

// Value: protects=the look from becoming a formality; fails_when=a row of links behind one short sentence, the lines a figure only shows around its callouts, or one reason for every place settles them; why_new=Cycle 0214: a measured chat put its links in a row behind each paragraph; seam=none; no_claim=other ways to answer without reading
test('a row of links without words, code that is only shown, and one reason for three places settle nothing', async () => {
  // Arrange
  const row = [1, 2, 3, 4, 5]
    .map((line) => linkTo('src/seats.ts', line))
    .join(' ')
  const article = `<h2 id="top">A booking is written once</h2><p>${SENTENCE} ${linkTo('src/seats.ts', 8)} ${linkTo('src/waiting.ts', 3)}</p><p>See the lines: ${row}</p>`
  const records = [
    {
      id: 'seat',
      kind: 'numbered-callouts',
      code: { path: 'src/seats.ts', line: 1, endLine: 9 },
      callouts: [{ line: 8, has: 'return seat', text: 'The seat goes back.' }],
    },
  ]
  const leftOut = [
    {
      path: 'src/seats.ts',
      line: 2,
      reason: 'seats.ts:2 is a detail of the code.',
    },
    {
      path: 'src/seats.ts',
      line: 5,
      reason: 'seats.ts:5 is a detail of the code.',
    },
    {
      path: 'src/waiting.ts',
      line: 2,
      reason: 'waiting.ts:2 is a detail of the code.',
    },
  ]

  // Act
  const lines = await lookAt(article, { records, leftOut })

  // Assert
  assert.match(lines[0], /at 3 of 3 places looked at/)
  assert.ok(
    lines.includes(
      '- 3 entries of `leftOut` share one sentence with two others or more; they answer nothing.',
    ),
  )
})

// Value: protects=an update that is about one changed file, and a small repository; fails_when=an update is asked about a page it did not write or about a file that is as the published Wiki has it, a Wiki written anew is asked about neither, or a repository the depth rules exempt is asked at all; why_new=Cycle 0214; seam=the published Wiki is a manifest written into the output folder; no_claim=the number of places an update is asked about
test('an update is asked about the changed files its pages explain, a Wiki written anew about all, and a small repository about none', async () => {
  // Arrange
  const page = (words) =>
    `<h2 id="top">A booking is written once</h2><p>${words} ${linkTo('src/seats.ts', 4)}</p>`
  const other = (name) => ({
    path: `${name}.html`,
    title: name,
    contentHtml: `<h2 id="top">${name}</h2><p>The page on ${name} stays.</p>`,
  })
  const more = [other('doors'), other('lights')]
  const published = (words, files) => ({ article: page(words), files })

  // Act
  const looks = {
    keptPage: await lookAt(page(SENTENCE), {
      more,
      published: published(SENTENCE, 'changed'),
    }),
    keptFile: await lookAt(page(SENTENCE), {
      more,
      published: published('Old words.', 'same'),
    }),
    changedFile: await lookAt(page(SENTENCE), {
      more,
      published: published('Old words.', 'changed'),
    }),
    writtenAnew: await lookAt(page(SENTENCE), {
      published: published('Old words.', 'same'),
    }),
    small: await lookAt(
      `<h2 id="top">The list is asked once</h2><p>${SENTENCE} ${linkTo('src/waiting.ts', 3)}</p>`,
      { files: ['src/waiting.ts'] },
    ),
  }

  // Assert
  assert.deepEqual(
    Object.fromEntries(
      Object.entries(looks).map(([name, lines]) => [
        name,
        lines[2]?.trim() ?? 'not asked',
      ]),
    ),
    {
      keptPage: 'not asked',
      keptFile: 'not asked',
      changedFile:
        'src/seats.ts, bookSeat: 2 if (!seat || seat.isTaken) return undefined · 5 } catch (error) {',
      writtenAnew:
        'src/seats.ts, bookSeat: 2 if (!seat || seat.isTaken) return undefined · 5 } catch (error) {',
      small: 'not asked',
    },
  )
})

// Value: protects=the order in which a chat meets the two checks, and that a chat meets the look at all: a publish stops for the source first and for the chapter tree once the pages have their last text; fails_when=the publisher publishes without the look, shows the tree beside it, or a preview is refused for it; why_new=Cycle 0214; seam=none; no_claim=that a chat reads the source
test('a publish waits for the second look before it shows the chapter tree, and a preview does not', async () => {
  await inSmallProject(async (root, manifestOf) => {
    // Arrange
    const text = `${FILES['src/seats.ts'].join('\n')}\n`
    await mkdir(join(root, 'src'))
    await writeFile(join(root, 'src/seats.ts'), text)
    const sha256 = createHash('sha256').update(text).digest('hex')
    const quote = 'export async function bookSeat(seat, guest) {'
    const pageOf = (name) => ({
      path: `${name}.html`,
      title: `Page ${name}`,
      ...(name === 'index' ? {} : { parent: 'index.html' }),
      contentHtml: `<h2 id="top">Page ${name}</h2><p>${name} ${'x'.repeat(1700)}. ${linkTo('src/seats.ts', 4)}</p><figure data-codebook-diagram="seat"></figure>`,
      sources: [
        { path: 'src/seats.ts', line: 1 },
        { path: 'cache.ts', line: 1 },
      ],
      diagrams: [
        {
          id: 'seat',
          title: 'A seat',
          caption: 'One part.',
          kind: 'flow',
          nodes: [
            {
              id: 'seat',
              label: 'bookSeat',
              row: 0,
              column: 0,
              sources: [{ path: 'src/seats.ts', line: 1, endLine: 1, quote }],
            },
          ],
          edges: [],
        },
      ],
    })
    const paths = {
      projectRoot: root,
      outputDirectory: join(root, '.codebook/wiki'),
    }
    const { stage, manifest: manifestPath } = await prepareWikiStage(paths)
    const manifest = manifestOf(['index', 'alpha', 'beta'].map(pageOf))
    manifest.includedSources.push({ path: 'src/seats.ts', sha256 })
    const publish = async (options) => {
      await writeFile(manifestPath, JSON.stringify(manifest))
      return publishWiki({
        ...paths,
        stageDirectory: stage,
        requireCheckedTree: true,
        ...options,
      }).then(
        (answer) =>
          answer.publishedFiles
            ? `published ${answer.publishedFiles}`
            : 'previewed',
        (error) => error.message.split('\n')[0],
      )
    }

    // Act
    const preview = await publish({ renderOnly: true })
    const first = await publish({ checkedTree: chapterTreeDigestOf(manifest) })
    manifest.leftOut = [
      {
        path: 'src/seats.ts',
        line: 2,
        reason: 'The page on seats lists who may book.',
      },
      {
        path: 'src/seats.ts',
        line: 5,
        reason: 'No reader of this page writes messages.',
      },
    ]
    const second = await publish({})
    const third = await publish({ checkedTree: chapterTreeDigestOf(manifest) })

    // Assert
    assert.deepEqual(
      { preview, first, second, third },
      {
        preview: 'previewed',
        first:
          'Publication waits for a second look at the source; nothing was written. The pages explain files that decide something at 2 of 2 places looked at, and no page links these lines:',
        second:
          'Publication waits for the chapter tree check of skill step 6; nothing was written.',
        third: 'published 3',
      },
    )
    assert.ok(
      (
        await readFile(join(paths.outputDirectory, 'index.html'), 'utf8')
      ).includes('Page index'),
    )
  })
})
