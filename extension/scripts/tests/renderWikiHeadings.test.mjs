import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'

import { renderWikiPages } from '../../skills/codebook/render-wiki.mjs'

import { inSmallProject } from './utils/smallWiki.mjs'

/**
 * A page made of sections, its outline naming each of their headings.
 * Called by the tests below.
 * @param {string} name - The page's file name without its ending; its title is `Page <name>`.
 * @param {[string, string][]} sections - Each section's heading and the HTML below it.
 * @returns The page, as an agent writes it into a candidate.
 * @example pageWith('index', [['Three tries are the limit', '<p>The fourth one throws.</p>']])
 */
const pageWith = (name, sections) => ({
  path: `${name}.html`,
  title: `Page ${name}`,
  contentHtml: sections
    .map(
      ([heading, body], index) =>
        `<h2 id="part-${index}">${heading}</h2>${body}`,
    )
    .join(''),
  outline: sections.map(([heading], index) => ({
    id: `part-${index}`,
    label: heading,
  })),
})

/** A paragraph that only the named page holds. */
const paragraphOf = (name) => `<p>The entry of ${name} expires on its own.</p>`

/**
 * Renders a candidate as `--render-only` does and tells what the publisher says.
 * Called by the tests below.
 * @param {object[]} pages - The candidate's pages.
 * @param {object[]} [publishedPages] - The pages of the Wiki that stands in the output folder; none stands there without them.
 * @returns {Promise<string>} `rendered`, or the refusal.
 */
const outcomeOf = (pages, publishedPages) =>
  inSmallProject(async (root, manifestOf) => {
    const outputDirectory = join(root, '.codebook/wiki')
    if (publishedPages) {
      await mkdir(outputDirectory, { recursive: true })
      await writeFile(
        join(outputDirectory, 'codebook-wiki.json'),
        JSON.stringify({
          ...manifestOf(publishedPages),
          generated: { revision: '0987654321', at: '2026-11-01' },
        }),
      )
    }
    return renderWikiPages(manifestOf(pages), {
      projectRoot: root,
      outputDirectory,
    }).then(
      () => 'rendered',
      (error) => error.message,
    )
  })

// Value: protects=a reader who chooses a page and a section by its heading: a script that gives every page one frame of headings is refused before the Wiki is out; fails_when=three pages with one heading are rendered, two are refused, or the refusal leaves out the heading, the number of its pages, what a heading is for or its example; why_new=Cycle 0212: a measured Wiki had the same six headings on all 30 pages, and its reader searched 3,232 words for one answer; seam=none; no_claim=whether a heading that stands once says a fact
test('a heading that stands on three pages is refused with the number of its pages, and one that stands on two pages is not', async () => {
  // Arrange
  const pageOf = (name, heading) =>
    pageWith(name, [[heading, paragraphOf(name)]])

  // Act
  const onThree = await outcomeOf([
    pageOf('index', 'The direct answer'),
    pageOf('cache', 'The direct answer'),
    pageOf('queue', 'The direct answer'),
    pageOf('clock', 'A tick lasts one second'),
  ])
  const onTwo = await outcomeOf([
    pageOf('index', 'The direct answer'),
    pageOf('cache', 'The direct answer'),
    pageOf('queue', 'A full queue refuses the job'),
    pageOf('clock', 'A tick lasts one second'),
  ])

  // Assert
  assert.equal(
    onThree,
    '1 heading stands on 3 or more of the pages this candidate writes or changes, so it says nothing about its page: “The direct answer” (3 pages: index.html, cache.html, queue.html). A reader chooses a page and a section by its heading, without the text below it: let each heading state the fact its section holds, such as “An entry expires after its limit”, in the article and in the outline. Only a heading above a list of links may repeat.',
  )
  assert.equal(onTwo, 'rendered')
})

// Value: protects=the same reader against a frame that a script fills with a number or the page's title; fails_when=headings that differ only in case, in a number or in the title of their page count as different ones; why_new=Cycle 0212; seam=none; no_claim=frames filled with other words
for (const [name, headingOf] of [
  [
    'their case',
    (index) => ['How it works', 'HOW IT WORKS', 'how it Works'][index],
  ],
  ['a number', (index) => `Part ${index + 1}: overview`],
  ['the title of their page', (_index, title) => `What ${title} is about`],
])
  test(`headings on three pages that differ only in ${name} are refused as one heading`, async () => {
    // Arrange
    const pages = ['index', 'cache', 'queue'].map((page, index) =>
      pageWith(page, [[headingOf(index, `Page ${page}`), paragraphOf(page)]]),
    )

    // Act
    const outcome = await outcomeOf(pages)

    // Assert
    assert.match(outcome, /^1 heading stands on 3 or more of the pages/)
    assert.ok(outcome.includes(`“${headingOf(0, 'Page index')}” (3 pages`))
  })

// Value: protects=a page whose heading is its own title, and three pages about languages or versions of one thing; fails_when=headings that hold nothing beside their page's title or a number count as one heading; why_new=Cycle 0212; seam=none; no_claim=whether such a heading is a good one
test('three pages whose heading is their own title are rendered', async () => {
  // Arrange
  const pages = ['index', 'cache', 'queue'].map((name) =>
    pageWith(name, [[`Page ${name}`, paragraphOf(name)]]),
  )

  // Act
  const outcome = await outcomeOf(pages)

  // Assert
  assert.equal(outcome, 'rendered')
})

// Value: protects=the outline on the right, the part of a page a reader chooses from; fails_when=three pages may give their outline one frame while their headings differ; why_new=Cycle 0212; seam=none; no_claim=an outline entry that differs from its heading in another way
test('an outline entry that stands on three pages is refused also when the headings of the articles differ', async () => {
  // Arrange
  const pages = ['index', 'cache', 'queue'].map((name) => ({
    ...pageWith(name, [[`The entry of ${name} expires`, paragraphOf(name)]]),
    outline: [{ id: 'part-0', label: 'Overview' }],
  }))

  // Act
  const outcome = await outcomeOf(pages)

  // Assert
  assert.ok(outcome.includes('“Overview” (3 pages'))
})

// Value: protects=a page's list of related chapters, whose heading names what it is and not a fact; fails_when=the heading above such a list is refused in an English or a Japanese Wiki, or one above a sentence that leads nowhere is let through because of its words; why_new=Cycle 0212: a measured Wiki closed all 30 pages with “Related chapters”, a good use, and another one closed 8 with a sentence that names no page; seam=none; no_claim=whether a list leads to useful pages
test('a heading above a list of links may stand on every page, and the same heading above a general sentence may not', async () => {
  // Arrange
  const names = ['index', 'cache', 'queue', 'clock']
  const pagesEndingWith = (heading, body) =>
    names.map((name) =>
      pageWith(name, [
        [`The entry of ${name} expires`, paragraphOf(name)],
        [heading, body],
      ]),
    )

  // Act
  const list = await outcomeOf(
    pagesEndingWith(
      'Related chapters',
      '<ul><li><a href="cache.html">How the cache forgets</a></li><li><a href="queue.html">A full queue</a></li></ul>',
    ),
  )
  const japaneseList = await outcomeOf(
    pagesEndingWith(
      '関連ページ',
      '<p>次は <a href="cache.html">キャッシュが忘れる条件</a> へ。</p>',
    ),
  )
  const sentence = await outcomeOf(
    pagesEndingWith(
      'Related chapters',
      '<p>Use the chapter list to go on with the parts of the system that interest you.</p>',
    ),
  )

  // Assert
  assert.equal(list, 'rendered')
  assert.equal(japaneseList, 'rendered')
  assert.ok(sentence.includes('“Related chapters” (4 pages'))
})

// Value: protects=a learner whose Wiki an earlier version published with one frame of headings: its update is about the changed source and goes through; fails_when=pages that keep their text, also with new source hashes in their links or under a new file name, are refused for their headings, or pages this update writes anew are not; why_new=Cycle 0212; seam=the published Wiki is a manifest written into the output folder, because this publisher publishes no such Wiki any more; no_claim=the time a chat needs for new headings on the pages it changes
test('an update of a Wiki with one frame of headings is refused only once it writes three such pages itself', async () => {
  // Arrange
  const names = ['index', 'cache', 'queue', 'clock', 'store']
  const framed = (name, text, hash = 'a') =>
    pageWith(name, [
      [
        'The direct answer',
        `<p>${text} <a href="vscode://laststance.codebook/source?root=/repo&path=cache.ts&line=1&sha256=${hash.repeat(64)}">the limit</a></p>`,
      ],
    ])
  const published = names.map((name) => framed(name, `Old words of ${name}.`))
  const updateOf = (changed) =>
    names.map((name) =>
      changed.includes(name)
        ? framed(name, `New words of ${name}.`)
        : framed(name, `Old words of ${name}.`, 'b'),
    )

  // Act
  const onlyLinks = await outcomeOf(updateOf([]), published)
  const twoPages = await outcomeOf(updateOf(['cache', 'queue']), published)
  const renamed = await outcomeOf(
    updateOf([]).map((page) =>
      page.path === 'index.html'
        ? page
        : { ...page, path: `parts/${page.path}` },
    ),
    published,
  )
  const threePages = await outcomeOf(
    updateOf(['cache', 'queue', 'clock']),
    published,
  )

  // Assert
  assert.deepEqual(
    { onlyLinks, twoPages, renamed },
    { onlyLinks: 'rendered', twoPages: 'rendered', renamed: 'rendered' },
  )
  assert.ok(
    threePages.includes(
      '“The direct answer” (3 pages: cache.html, queue.html, clock.html)',
    ),
  )
})

// Value: protects=a learner whose older Wiki names its lines in its links (`cache.ts:12`): a change that only moves lines is published without another word; fails_when=a page whose links or file names carry other numbers counts as written by the update, so the frame of the older Wiki stops it; why_new=review of 0.2.198: the version before published such an update; seam=the published Wiki is a manifest written into the output folder; no_claim=line numbers written otherwise
test('an update that only moves the line numbers of an older Wiki with one frame of headings is rendered', async () => {
  // Arrange
  const pagesAt = (line) =>
    ['index', 'cache', 'queue', 'clock'].map((name) =>
      pageWith(name, [
        [
          'Overview',
          `<p>The entry of ${name} expires (<code>cache.ts:${line}</code>). <a href="vscode://laststance.codebook/source?root=/repo&path=cache.ts&line=${line}&sha256=${'a'.repeat(64)}">cache.ts:${line}–${line + 2}</a></p>`,
        ],
      ]),
    )

  // Act
  const outcome = await outcomeOf(pagesAt(3), pagesAt(1))

  // Assert
  assert.equal(outcome, 'rendered')
})

// Value: protects=the same learner once the chat adds an answer to pages of the older Wiki: what stood there already is not held against the update; fails_when=a sentence added to three pages brings up the headings they had before, or a frame the update itself adds to them is let through; why_new=review of 0.2.198; seam=the published Wiki is a manifest written into the output folder; no_claim=pages whose words the update replaces, which count as written anew
test('an update that adds a sentence to three pages is not refused for the headings they had, and is refused for one heading it adds to all three', async () => {
  // Arrange
  const names = ['index', 'cache', 'queue', 'clock']
  const pagesWith = (added, furtherHeading) =>
    names.map((name) =>
      pageWith(name, [
        ['Overview', `<p>The entry of ${name} expires on its own.${added}</p>`],
        ...(furtherHeading ? [[furtherHeading, paragraphOf(name)]] : []),
      ]),
    )

  // Act
  const withSentence = await outcomeOf(
    pagesWith(' Who asks next waits.'),
    pagesWith(''),
  )
  const withHeading = await outcomeOf(
    pagesWith(' Who asks next waits.', 'What fails'),
    pagesWith(''),
  )

  // Assert
  assert.equal(withSentence, 'rendered')
  assert.match(
    withHeading,
    /^1 heading stands .*: “What fails” \(4 pages: index\.html, cache\.html, queue\.html …\)\./,
  )
})

// Value: protects=a reader who chooses between pages by the number their headings state; fails_when=headings that state another limit or another status each are refused as one; why_new=review of 0.2.198: “The limit is 20 MB” was said to stand on pages that say 5 MB and 100 MB; seam=none; no_claim=numbers that count parts, which are left out of the comparison
test('headings that state a different number on each page are rendered', async () => {
  // Arrange
  const pageOf = (name, heading) =>
    pageWith(name, [[heading, paragraphOf(name)]])

  // Act
  const outcomes = {
    limits: await outcomeOf([
      pageOf('index', 'The limit is 20 MB'),
      pageOf('cache', 'The limit is 5 MB'),
      pageOf('queue', 'The limit is 100 MB'),
    ]),
    tries: await outcomeOf([
      pageOf('index', '3 tries end the call'),
      pageOf('cache', '5 tries end the call'),
      pageOf('queue', '7 tries end the call'),
    ]),
  }

  // Assert
  assert.deepEqual(outcomes, { limits: 'rendered', tries: 'rendered' })
})

// Value: protects=a chat that has to change such headings: it finds each one on its page by the words that stand there; fails_when=the refusal gives the words of the first page for all of them; why_new=review of 0.2.198; seam=none; no_claim=pages beyond the first three
test('the refusal of a frame that carries the title of its page names the words of each page', async () => {
  // Arrange
  const pages = ['index', 'cache', 'queue'].map((name) =>
    pageWith(name, [[`What Page ${name} is about`, paragraphOf(name)]]),
  )

  // Act
  const outcome = await outcomeOf(pages)

  // Assert
  assert.ok(
    outcome.includes(
      '“What Page index is about” (3 pages: index.html, cache.html as “What Page cache is about”, queue.html as “What Page queue is about”)',
    ),
    outcome,
  )
})

// Value: protects=a reader of a figure, whose callouts say what their lines do here; fails_when=words that a script gives any line of a shape are rendered on three pages, or two pages with the same words, a table's results and texts that differ only by their own words are refused; why_new=Cycle 0214: 64 of the 67 callouts of a measured Wiki were such words, “This line marks a concrete step” on 15 pages among them; seam=none; no_claim=whether words that stand once are true
test('words beside the lines of figures that stand on three pages are refused with the pages, and words of their own are not', async () => {
  // Arrange
  const pageOf = (name, text) => ({
    ...pageWith(name, [
      [
        `The entry of ${name} expires`,
        `${paragraphOf(name)}<figure data-codebook-explainer="limit"></figure>`,
      ],
    ]),
    explainers: {
      version: 1,
      records: [
        {
          id: 'limit',
          kind: 'numbered-callouts',
          title: 'The limit',
          point: 'Three tries are the most.',
          code: { path: 'cache.ts', line: 1, endLine: 5 },
          callouts: [
            { line: 1, has: 'limit = 3', text },
            { line: 2, has: 'tries', text: `Counts the tries of ${name}.` },
            {
              line: 3,
              has: 'wait',
              text: `Waits before ${name} is asked again.`,
            },
          ],
        },
      ],
    },
  })
  const template = 'This line marks a step of the behavior above.'

  // Act
  const onThree = await outcomeOf(
    ['index', 'cache', 'queue'].map((name) => pageOf(name, template)),
  )
  const onTwo = await outcomeOf([
    pageOf('index', template),
    pageOf('cache', template),
    pageOf('queue', 'The queue gives up after the third try.'),
  ])

  // Assert
  assert.equal(
    onThree,
    '1 text stands beside lines of figures on 3 or more of the pages this candidate writes or changes: “This line marks a step of the behavior above.” (3 pages: index.html, cache.html, queue.html). Words that fit any line tell nothing of this one: read the line in its function and say what it does here, such as “The third failure is the last one”, or take a figure that needs no such words.',
  )
  assert.equal(onTwo, 'rendered')
})
