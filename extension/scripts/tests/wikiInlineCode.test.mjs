import assert from 'node:assert/strict'
import { join } from 'node:path'
import { test } from 'node:test'

import { withInlineCode } from '../../skills/codebook/render-wiki-diagrams.mjs'
import { renderWikiPages } from '../../skills/codebook/render-wiki.mjs'

import { flowRecord, inSmallProject } from './utils/smallWiki.mjs'

// Value: protects=a learner reads code as code when a chat writes Markdown into an article, its title, its outline, a caption or a drawing; fails_when=one of these places shows a backtick; why_new=Cycle 0210: a measured Wiki showed 213 pairs of backticks to its reader; seam=none (a whole page is rendered); no_claim=other Markdown, such as **bold**
test('a page whose text marks code with backticks shows code in the article and the caption, and no backtick in its title, outline and drawing', async () => {
  await inSmallProject(async (root, manifestOf) => {
    // Arrange
    const diagram = flowRecord(
      'limit',
      [
        ['caller', 0, 0],
        ['store', 0, 1],
      ],
      [['caller', 'store', 'reads `limit`']],
    )
    diagram.caption = 'Only `limit` decides.'
    const manifest = manifestOf([
      {
        path: 'index.html',
        title: 'What `limit` stops',
        outline: [{ id: 'top', label: 'How `limit` is read' }],
        contentHtml:
          '<h2 id="top">How `limit` is read</h2><p>The fourth call to `read()` fails.</p><figure data-codebook-diagram="limit"></figure>',
        diagrams: [diagram],
      },
    ])

    // Act
    const { pages } = await renderWikiPages(manifest, {
      projectRoot: root,
      outputDirectory: join(root, 'wiki'),
    })
    const html = pages.get('index.html')

    // Assert
    assert.ok(html.includes('<h1 id="article-title">What limit stops</h1>'))
    assert.ok(html.includes('<a href="#top">How limit is read</a>'))
    assert.ok(html.includes('<h2 id="top">How <code>limit</code> is read</h2>'))
    assert.ok(
      html.includes('<p>The fourth call to <code>read()</code> fails.</p>'),
    )
    assert.ok(
      html.includes(
        '<figcaption>Only <code>limit</code> decides.</figcaption>',
      ),
    )
    assert.ok(html.includes('>reads limit</tspan>'))
    assert.equal(html.includes('reads `limit`'), false)
  })
})

// Value: protects=a page that explains a template literal, a shell command or Markdown itself keeps its backticks; fails_when=a backtick inside code, pre, kbd or samp, in an attribute or a comment, as a character reference, alone, or as a tagged template becomes an element; why_new=Cycle 0210; seam=none; no_claim=text that quotes two backticks around one word on purpose outside of code, which reads as code
for (const [name, content] of [
  [
    'inside code',
    '<p>Write <code>`${name}`</code>.</p><pre>echo `date`</pre><kbd>`</kbd><samp>`x`</samp>',
  ],
  ['in an attribute or a comment', '<p title="`a`">Text</p><!-- `b` -->'],
  ['as a character reference', '<p>&#96;kept&#96;</p>'],
  [
    'alone or named in a sentence',
    '<p>Between ` and ` stands code; a ` b.</p>',
  ],
  ['of a tagged template', '<p>The tag sql`SELECT 1` runs a query.</p>'],
  ['around markup', '<p>`one <b>two</b> three`</p>'],
])
  test(`a backtick ${name} stays as it is written`, () => {
    // Arrange / Act
    const written = withInlineCode(content)

    // Assert
    assert.equal(written, content)
  })

// Value: protects=code with a < of its own, with character references and between Japanese words is shown as code; fails_when=the text before a < is read apart from the text behind it, or a letter outside ASCII counts as a part of the code's name; why_new=Cycle 0210; seam=none; no_claim=double backticks
test('a comparison, a type and a name between Japanese words become code', () => {
  // Arrange / Act
  const written = withInlineCode(
    '<p>While `tries < 3`, `Promise&lt;string&gt;` is kept; 関数`save`を呼ぶ。</p>',
  )

  // Assert
  assert.equal(
    written,
    '<p>While <code>tries < 3</code>, <code>Promise&lt;string&gt;</code> is kept; 関数<code>save</code>を呼ぶ。</p>',
  )
})
