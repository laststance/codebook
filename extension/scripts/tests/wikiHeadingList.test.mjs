import assert from 'node:assert/strict'
import { join } from 'node:path'
import { test } from 'node:test'

import { renderWikiPages } from '../../skills/codebook/render-wiki.mjs'

import { inSmallProject } from './utils/smallWiki.mjs'

/** Renders pages of the invented project and answers the hidden list of headings of one of them. */
const listOf = (pages, path) =>
  inSmallProject(async (root, manifestOf) => {
    const html = (
      await renderWikiPages(manifestOf(pages), {
        projectRoot: root,
        outputDirectory: join(root, 'wiki'),
      })
    ).get(path)
    return /<ul class="heading-hits"[^>]*>([\s\S]*?)<\/ul><\/nav>/.exec(html)[1]
  })

// Value: protects=a reader who looks for a section by words of its heading finds it from every page, also in a page opened from disk; fails_when=a heading is missing, its link is wrong from a page in a folder, its anchor is the one the reader renames, a list of links is offered as a section, or its text runs as markup; why_new=Cycle 0214: a third of the words two measured readers were shown were search results; seam=none; no_claim=what the field in the page finds (wiki-reader-dom-qa.mjs)
test('every page carries the headings of all pages with their links and first sentences, except those above lists of links', async () => {
  // Arrange
  const pages = [
    {
      path: 'index.html',
      title: 'The `cache`',
      outline: [{ id: 'part', label: 'An entry & its limit' }],
      contentHtml:
        '<div id="part"><h2>An entry &amp; its limit</h2><p>It expires after <code>limit</code> tries. Then it is asked again.</p></div><h2 id="more">Related chapters</h2><ul><li><a href="parts/queue.html">The queue</a></li></ul>',
    },
    {
      path: 'parts/queue.html',
      title: 'The queue',
      outline: [{ id: 'qa-form', label: 'A full `queue` refuses the job' }],
      contentHtml:
        '<h2 id="qa-form">A full `queue` refuses the job</h2><p>&lt;b&gt;Nobody&lt;/b&gt; waits.</p>',
    },
  ]

  // Act
  const fromTheOverview = await listOf(pages, 'index.html')
  const fromTheFolder = await listOf(pages, 'parts/queue.html')

  // Assert
  assert.equal(
    fromTheOverview,
    '<li hidden><a class="hit-page" href="index.html">The cache</a><ul><li hidden><a href="index.html#part">An entry &amp; its limit</a><span class="hit-sentence">It expires after limit tries.</span></li></ul></li><li hidden><a class="hit-page" href="parts/queue.html">The queue</a><ul><li hidden><a href="parts/queue.html#page-qa-form">A full queue refuses the job</a><span class="hit-sentence">&lt;b&gt;Nobody&lt;/b&gt; waits.</span></li></ul></li>',
  )
  assert.ok(
    fromTheFolder.includes(
      '<a href="../index.html#part">An entry &amp; its limit</a>',
    ),
  )
})

// Value: protects=the size of a large Wiki, whose every page carries the list; fails_when=the first sentences stay in a list that is larger than 64 KiB with them, or the headings go too; why_new=Cycle 0214; seam=none; no_claim=how long a browser takes to read the list
test('the list of a Wiki with many long sentences holds its headings alone', async () => {
  // Arrange
  const pages = Array.from({ length: 60 }, (_unused, index) => ({
    path: index ? `part-${index}.html` : 'index.html',
    title: `Part ${index}`,
    contentHtml: `<h2 id="top">Part ${index}</h2><p>${'word '.repeat(80)}.</p>${Array.from({ length: 7 }, (_same, at) => `<h2 id="rule-${at}">Rule ${String.fromCharCode(97 + at)} of ${String.fromCharCode(97 + (index % 26)).repeat(3 + Math.floor(index / 26))} holds</h2><p>${'word '.repeat(80)}.</p>`).join('')}`,
  }))

  // Act
  const list = await listOf(pages, 'index.html')

  // Assert
  assert.equal(list.includes('hit-sentence'), false)
  assert.ok(list.includes('<a href="part-59.html#rule-6">'))
})
