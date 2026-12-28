import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import {
  prepareWikiStage,
  publishWiki,
} from '../../skills/codebook/publish-wiki.mjs'
import { renderWikiPages } from '../../skills/codebook/render-wiki.mjs'

const SOURCE = 'export const doors = 5;\n'

/** Makes a project with one source file. Called by every test below. @returns Its real path. */
async function projectOf(context) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), 'codebook-inner-links-')),
  )
  context.after(() => rm(root, { recursive: true, force: true }))
  await writeFile(join(root, 'doors.ts'), SOURCE)
  return root
}

/**
 * Writes the manifest of an overview and a page in a folder below it.
 * @param root - The project folder.
 * @param overviewHtml - What the overview holds below its heading.
 * @param detailsHtml - The same for `parts/details.html`.
 */
const manifestOf = (root, overviewHtml, detailsHtml = '') => {
  const pageOf = (path, title, html) => ({
    path,
    title,
    section: 'Guide',
    contentHtml: `<h2 id="flow">${title}</h2><p>Text.</p>${html}`,
    sources: [{ path: 'doors.ts', line: 1 }],
    outline: [{ id: 'flow', label: title }],
  })
  return {
    schemaVersion: 1,
    readerVersion: 2,
    repositoryRoot: root,
    assets: ['images/plan of doors.png'],
    excludedPaths: [],
    generated: { at: '2026-12-28T00:00:00Z' },
    includedSources: [
      {
        path: 'doors.ts',
        sha256: createHash('sha256').update(SOURCE).digest('hex'),
      },
    ],
    pages: [
      pageOf('index.html', 'Overview', overviewHtml),
      pageOf('parts/details.html', 'Details', detailsHtml),
    ],
  }
}

const render = (manifest, root) =>
  renderWikiPages(manifest, {
    projectRoot: root,
    outputDirectory: join(root, '.codebook/wiki'),
  })

// Value: protects=a reader who presses a link of a Wiki and gets nowhere: such a page is never published, and its author learns at once which link of which page is wrong; fails_when=one of these addresses is published, or the refusal does not name the page and the address; no_claim=links to the web
test('a link or an image that leads nowhere inside the Wiki refuses it, named with its page and what is missing', async (context) => {
  // Arrange
  const root = await projectOf(context)
  const manifest = manifestOf(
    root,
    '<p><a href="parts/gone.html">Gone</a> <a href="#nowhere">Up</a> <a href="parts/details.html#old">Old</a> ' +
      '<a href="/index.html">From the root</a> <a href="../../doors.ts">Source</a> <img src="images/gone.png" alt="Plan"> <img src="parts/details.html" alt="Page"></p>',
    '<p><a href="index.html">Overview</a></p>',
  )

  // Act / Assert
  await assert.rejects(render(manifest, root), {
    message: [
      '8 links or images of articles lead nowhere inside the Wiki. Correct the address, or remove the link and keep its words:',
      '- index.html → parts/gone.html: the Wiki has no page or image parts/gone.html',
      '- index.html → #nowhere: the page has no element with this id',
      '- index.html → parts/details.html#old: parts/details.html has no element with this id',
      '- index.html → /index.html: it begins at the root of the site, not at the page; write the way from the page',
      '- index.html → ../../doors.ts: the Wiki has no page or image ../../doors.ts',
      '- index.html → images/gone.png: the Wiki has no page or image images/gone.png',
      '- index.html → parts/details.html: parts/details.html is a page and no image; write a link to it',
      '- parts/details.html → index.html: the Wiki has no page or image parts/index.html',
    ].join('\n'),
  })
})

// Value: protects=the links an author writes that a browser follows; fails_when=a query, an encoded name, the top of a page, an id a figure is drawn with or one the reader has itself is taken for missing, or an address in a comment or in shown code for a link; no_claim=none
test('a link that leads to a page, a place of one, an image or the web is published', async (context) => {
  // Arrange
  const root = await projectOf(context)
  const manifest = manifestOf(
    root,
    '<h3 id="größe">Size</h3><p id="qa-form">A form</p>' +
      '<p><a href="#">Top</a> <a href="#TOP">Top</a> <a href="#flow">Flow</a> <a href="">Again</a> ' +
      '<a href="#gr%C3%B6%C3%9Fe">Size</a> <a href="#größe">Size</a> <a href="#qa-form">Form</a> ' +
      '<a href="parts/details.html?from=overview#flow">Details</a> <a href="./parts/details.html#:~:text=Text">Text</a> ' +
      '<a href="images/plan%20of%20doors.png">Plan</a> <img src="images/plan of doors.png" alt="Plan"> ' +
      '<a href="https://example.org/#none">Web</a> <a href="mailto:team@example.org">Mail</a></p>' +
      '<!-- <a href="gone.html">Old</a> --><pre>&lt;a href="gone.html"&gt;</pre>',
    '<p><a href="../index.html#größe">Size</a> <img src="../images/plan of doors.png" alt="Plan"></p>',
  )

  // Act
  const { pages } = await render(manifest, root)

  // Assert
  assert.equal(pages.size, 2)
  assert.ok(
    pages
      .get('parts/details.html')
      .includes('<a href="../index.html#größe">Size</a>'),
  )
})

test('of twelve links that lead nowhere the refusal names ten and counts the other two', async (context) => {
  // Arrange
  const root = await projectOf(context)
  const links = Array.from(
    { length: 12 },
    (_, index) => `<a href="#gone-${index + 1}">Gone</a>`,
  )
  const manifest = manifestOf(root, `<p>${links.join(' ')}</p>`)

  // Act
  const refusal = await render(manifest, root).then(
    () => '',
    (error) => error.message,
  )

  // Assert
  assert.match(refusal, /^12 links or images /)
  assert.match(refusal, /→ #gone-10: .*\n- and 2 more$/)
})

// Value: protects=a learner whose Wiki was made when such links were still published: it stays as it is, and its update says what to correct; fails_when=the preparation refuses the older Wiki, the update removes it, or the corrected candidate is still refused; no_claim=the reader's own checks
test('a Wiki published earlier with a link that leads nowhere can be prepared for an update, which names the link until it is corrected', async (context) => {
  // Arrange: a Wiki as an earlier publisher left it, without a record of its publication.
  const root = await projectOf(context)
  const outputDirectory = join(root, '.codebook/wiki')
  const earlier = manifestOf(root, '<p><a href="#gone">See the rule</a></p>')
  earlier.assets = []
  await mkdir(join(outputDirectory, 'parts'), { recursive: true })
  await writeFile(
    join(outputDirectory, 'codebook-wiki.json'),
    JSON.stringify(earlier),
  )
  for (const { path } of earlier.pages)
    await writeFile(join(outputDirectory, path), '<p>An earlier page.</p>')

  // Act
  const { stage, manifest: manifestPath } = await prepareWikiStage({
    projectRoot: root,
    outputDirectory,
    adoptExisting: true,
  })
  const candidate = JSON.parse(await readFile(manifestPath, 'utf8'))
  candidate.generated.at = '2026-12-29T00:00:00Z'
  await writeFile(manifestPath, JSON.stringify(candidate))
  const publish = () =>
    publishWiki({ projectRoot: root, outputDirectory, stageDirectory: stage })
  const refusal = await publish().then(
    () => '',
    (error) => error.message,
  )
  const pageAfterRefusal = await readFile(
    join(outputDirectory, 'index.html'),
    'utf8',
  )
  candidate.pages[0].contentHtml = candidate.pages[0].contentHtml.replace(
    '<a href="#gone">See the rule</a>',
    'See the rule',
  )
  await writeFile(manifestPath, JSON.stringify(candidate))
  await publish()

  // Assert
  assert.match(refusal, /- index\.html → #gone: the page has no element/)
  assert.equal(pageAfterRefusal, '<p>An earlier page.</p>')
  assert.match(
    await readFile(join(outputDirectory, 'index.html'), 'utf8'),
    /<p>See the rule<\/p>/,
  )
})
