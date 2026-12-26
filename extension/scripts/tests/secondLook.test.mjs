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
 * @param {{ leftOut?: object[], files?: string[], published?: { article: string, files: 'same' | 'changed' | 'no list', unchanged?: string[], leftOut?: object[], more?: object[] }, records?: object[], more?: object[] }} [wiki] - What else the manifest holds: its `leftOut`, the files it indexes, the page's figures, further pages, and the published Wiki: its page's article, whether its files were the same (`unchanged` names those that were beside changed ones), its `leftOut`, and its further pages where they differ.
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
            ...(published.more ?? more),
          ]),
          leftOut: published.leftOut,
          includedSources:
            published.files === 'no list'
              ? {}
              : manifest.includedSources.map(({ path, sha256 }) => ({
                  path,
                  sha256:
                    published.files === 'same' ||
                    published.unchanged?.includes(path)
                      ? sha256
                      : 'f'.repeat(64),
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
    'Publication waits for a second look at the source; nothing was written. The pages explain files that decide something at 5 of 5 places looked at, and no page tells of these lines beside a link to them:',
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
      '- 3 entries of `leftOut` answer nothing, because they share one sentence with two others or more: src/seats.ts:2, src/seats.ts:5, src/waiting.ts:2. Give each line a reason of its own.',
    ),
  )
})

// Value: protects=a reader of a page whose links stand in a row behind its paragraphs: its file is asked about like any other, and the chat learns why its links did not count; fails_when=such a page is not asked at all, or the refusal does not name the lines whose links stand without words; why_new=review of 0.2.198: a row of links took its file out of the look; seam=none; no_claim=files that only `sources` names
test('a file whose links stand in a row behind the paragraph is asked about, and the refusal names the lines that are linked without words', async () => {
  // Arrange
  const article = `<h2 id="top">A booking is written once</h2><p>${SENTENCE}</p><p>Sources: ${linkTo('src/seats.ts', 1)} ${linkTo('src/seats.ts', 2)}</p>`

  // Act
  const lines = await lookAt(article)

  // Assert
  assert.equal(
    lines[2],
    '    src/seats.ts, bookSeat: 2 if (!seat || seat.isTaken) return undefined · 5 } catch (error) {',
  )
  assert.ok(
    lines.includes(
      '- These lines are linked, but with fewer than 40 characters of text for each link beside them: src/seats.ts:2. Put each link into the sentence, the table row or the list item that tells of its line.',
    ),
  )
})

// Value: protects=a chat that tells of a line in a table with a column for the source, or above a line break; fails_when=the words of the row or of the paragraph do not count for the link in it, so the refusal says that nobody tells of a line that is told and linked; why_new=review of 0.2.198; seam=none; no_claim=layouts other than a table row and a line break
for (const [name, told] of [
  [
    'a table row',
    (line) =>
      `<table><tr><td>${SENTENCE}</td><td>${linkTo('src/seats.ts', line)}</td></tr></table>`,
  ],
  [
    'a paragraph with a line break',
    (line) => `<p>${SENTENCE}<br>${linkTo('src/seats.ts', line)}</p>`,
  ],
])
  test(`a link beside the words of ${name} answers for its line`, async () => {
    // Arrange / Act
    const lines = await lookAt(
      `<h2 id="top">A booking is written once</h2><p>${SENTENCE} ${linkTo('src/seats.ts', 4)}</p>${told(2)}${told(5)}`,
    )

    // Assert
    assert.deepEqual(lines, [])
  })

// Value: protects=a chat that gave a reason and is asked again: it learns what is wrong with the entry, so its next try can meet it; fails_when=an entry with a reason that is too long, or with no line, is passed over in silence; why_new=review of 0.2.198: a reason of 241 characters brought the same refusal back without a word; seam=none; no_claim=reasons that say nothing
test('an entry of leftOut whose reason is too long or whose line is no number is named with what to change', async () => {
  // Arrange
  const article = `<h2 id="top">A booking is written once</h2><p>${SENTENCE} ${linkTo('src/seats.ts', 4)}</p>`
  const leftOut = [
    { path: 'src/seats.ts', line: 2, reason: 'long '.repeat(41) },
    {
      path: 'src/seats.ts',
      line: '5-7',
      reason: 'The page on messages tells it.',
    },
  ]

  // Act
  const lines = await lookAt(article, { leftOut })

  // Assert
  assert.deepEqual(
    lines.filter((line) => line.includes('of `leftOut` answer')),
    [
      '- 1 entry of `leftOut` answers nothing, because its reason has more than 200 characters or is empty: src/seats.ts:2. Say it in one short sentence.',
      '- 1 entry of `leftOut` answers nothing, because it names no line of a file: src/seats.ts:5-7. Write "path" and the number of one line as "line".',
    ],
  )
  assert.ok(lines.some((line) => line.includes('at most 200 characters')))
})

// Value: protects=the reader of an update who asks what the changed code decides: a reason that was given for another line does not answer for the code that stands there now; fails_when=an entry the published Wiki had already settles a place of a file that changed since, or the refusal does not say so; an entry for an unchanged file, or one that is written anew, does not count; why_new=review of 0.2.198; seam=the published Wiki is a manifest written into the output folder; no_claim=whether the old reason would still hold
test('a reason of the published Wiki does not answer for a file that changed since, and one that is written anew does', async () => {
  // Arrange
  const article = (words) =>
    `<h2 id="top">A booking is written once</h2><p>${words} ${linkTo('src/seats.ts', 2)}</p>`
  const others = ['doors', 'lights'].map((name) => ({
    path: `${name}.html`,
    title: name,
    contentHtml: `<p>The page on ${name} stays.</p>`,
  }))
  const entry = (reason) => [{ path: 'src/seats.ts', line: 5, reason }]
  const kept = entry('An empty note is told on the page about the form.')
  const published = {
    article: article('Old words about a seat are here.'),
    files: 'changed',
    leftOut: kept,
  }

  // Act
  const carried = await lookAt(article(SENTENCE), {
    more: others,
    published,
    leftOut: kept,
  })
  const renewed = await lookAt(article(SENTENCE), {
    more: others,
    published,
    leftOut: entry('The page on messages tells what a guest reads.'),
  })

  // Assert
  assert.equal(carried[2], '    src/seats.ts, bookSeat: 5 } catch (error) {')
  assert.ok(
    carried.includes(
      '- 1 entry of `leftOut` answers nothing, because the published Wiki had it for an earlier version of its file: src/seats.ts:5. Read the line as it is now, then tell of it or give it a reason in new words.',
    ),
  )
  assert.deepEqual(renewed, [])
})

// Value: protects=a chat that answers for an update on one page more: the answer settles its places and brings up none in files that did not change; fails_when=an answer that makes more than half of the pages differ turns the update into a Wiki written anew, whose every file is asked about; why_new=review of 0.2.198: 2 places became 12; seam=the published Wiki is a manifest written into the output folder; no_claim=an update that replaces the words of its pages
test('an answer on a further page of an update asks about no file that is as the published Wiki has it', async () => {
  // Arrange: the same two pages in the published Wiki and in the update, whose first one cites the changed file.
  const pageOn = (path, words, line) =>
    `<h2 id="top">${path}</h2><p>${words}</p><p>${SENTENCE} ${linkTo(path, line)}</p>`
  const second = (words) => [
    {
      path: 'waiting.html',
      title: 'Waiting',
      contentHtml: pageOn('src/waiting.ts', words, 3),
    },
  ]
  const old = 'The list is asked once. Nobody waits twice. The first one goes.'
  const answer =
    'The list is asked once. Nobody waits twice. The first one goes. Who is late learns of it by a message that names the seat.'

  // Act
  const looks = await lookAt(pageOn('src/seats.ts', `${old} It is new.`, 4), {
    more: second(answer),
    published: {
      article: pageOn('src/seats.ts', old, 4),
      more: second(old),
      files: 'changed',
      unchanged: ['src/waiting.ts'],
    },
  })

  // Assert
  assert.deepEqual(
    looks.filter((line) => line.startsWith('    ')).map((line) => line.trim()),
    [
      'src/seats.ts, bookSeat: 2 if (!seat || seat.isTaken) return undefined · 5 } catch (error) {',
    ],
  )
})

// Value: protects=an update after lines moved: nothing of a page's words changed, so nothing is asked, though every link carries another number; fails_when=a page counts as written because a line number in a link or behind a file name changed; why_new=review of 0.2.198: an update of eight pages was asked about eight unchanged files; seam=the published Wiki is a manifest written into the output folder; no_claim=line numbers written otherwise
test('an update in which only line numbers moved is asked nothing', async () => {
  // Arrange
  const article = (line) =>
    `<h2 id="top">A booking is written once</h2><p>${SENTENCE} ${linkTo('src/seats.ts', line)} See also <code>src/waiting.ts:${line}</code>.</p>`

  // Act
  const lines = await lookAt(article(6), {
    published: { article: article(4), files: 'changed' },
  })

  // Assert
  assert.deepEqual(lines, [])
})

// Value: protects=an owner whose Wiki was adopted from an old skill, and one whose Node.js has no Map.groupBy (Node 20); fails_when=the look ends with an error of the runtime; why_new=review of 0.2.198; seam=the method is taken away for the test; no_claim=other gaps of an older Node.js
test('the look works over a published manifest whose source index is no list, and without Map.groupBy', async (context) => {
  // Arrange
  const { groupBy } = Map
  context.after(() => Object.assign(Map, { groupBy }))
  Map.groupBy = undefined
  const article = (words) =>
    `<h2 id="top">A booking is written once</h2><p>${words} ${linkTo('src/seats.ts', 4)}</p>`

  // Act
  const lines = await lookAt(article(SENTENCE), {
    published: {
      article: article(`${SENTENCE} The old words.`),
      files: 'no list',
    },
  })

  // Assert
  assert.match(lines[0], /at 2 of 2 places looked at/)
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
          'Publication waits for a second look at the source; nothing was written. The pages explain files that decide something at 2 of 2 places looked at, and no page tells of these lines beside a link to them:',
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
