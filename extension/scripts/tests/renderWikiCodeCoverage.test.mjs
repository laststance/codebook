import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import fileSystem, {
  mkdir,
  mkdtemp,
  realpath,
  rename,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'

import {
  codeLeftOutOf,
  renderWikiPages,
} from '../../skills/codebook/render-wiki.mjs'

/**
 * Writes the given files into a project folder and answers the Wiki manifest of one overview page.
 * Called by every test of the renderer's code coverage check.
 * @param root - The project folder.
 * @param files - File text by relative path; every one is an included source.
 * @param pageOverrides - Fields of the overview page that replace the defaults (`sources`, `contentHtml`, `diagrams`).
 * @param manifestOverrides - Fields of the manifest that replace the defaults (`coverageExceptions`).
 * @returns The manifest, as an agent writes it into a candidate.
 * @example await manifestOf(root, { 'a.ts': 'export const a = 1;\n' })
 */
async function manifestOf(
  root,
  files,
  pageOverrides = {},
  manifestOverrides = {},
) {
  for (const [path, text] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true })
    await writeFile(join(root, path), text)
  }
  return {
    schemaVersion: 1,
    readerVersion: 2,
    repositoryRoot: root,
    assets: [],
    generated: { revision: '1234567890', at: '2026-11-10' },
    includedSources: Object.entries(files).map(([path, text]) => ({
      path,
      sha256: createHash('sha256').update(text).digest('hex'),
    })),
    pages: [
      {
        path: 'index.html',
        title: 'Overview',
        section: 'Guide',
        contentHtml: '<h2 id="flow">Flow</h2><p>Text.</p>',
        sources: [{ path: 'a.ts', line: 1 }],
        outline: [{ id: 'flow', label: 'Flow' }],
        ...pageOverrides,
      },
    ],
    ...manifestOverrides,
  }
}

/**
 * Renders a manifest and tells whether the renderer accepted it.
 * Called by the tests below to compare the accepted and the refused case.
 * @param manifest - The manifest to render.
 * @param root - The project folder.
 * @returns `rendered`, or the refusal's message.
 * @example await outcomeOf(manifest, root) // => 'rendered'
 */
async function outcomeOf(manifest, root) {
  return renderWikiPages(manifest, {
    projectRoot: root,
    outputDirectory: join(root, '.codebook/wiki'),
  }).then(
    () => 'rendered',
    (error) => error.message,
  )
}

/**
 * Runs a test body in a fresh real project folder and removes it afterwards.
 * Called by every test below.
 * @param body - The test body, given the folder.
 * @example await inProject(async (root) => {})
 */
async function inProject(body) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), 'codebook-render-coverage-')),
  )
  try {
    await body(root)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

const A = 'export const a = 1;\n'
const B = 'export const b = 2;\n'

// Value: protects=the learner who opens a published LLM Wiki and expects every application module of the repository to be explained: the agent once published a thin Wiki that left the login page and the invoice pages cited by no page; fails_when=the renderer accepts a Wiki that leaves an included code file uncited and unlisted, or its refusal does not name the file; why_new=Cycle 0113 (C113-W1); seam=none (the real renderer); no_claim=that a cited file is explained well
test('a Wiki that leaves an included code file cited by no page is refused, and the refusal names that file', async () => {
  await inProject(async (root) => {
    // Arrange
    const manifest = await manifestOf(root, {
      'a.ts': A,
      'app/login/page.tsx': B,
    })

    // Act
    const outcome = await outcomeOf(manifest, root)

    // Assert
    assert.equal(
      outcome,
      'The Wiki leaves 1 included code file unexplained: app/login/page.tsx. Explain each in a page and cite it, or list it (or its folder ending with /) under coverageExceptions with the reason it needs no explanation.',
    )
  })
})

// Value: protects=an agent that explains a module in prose and cites it with an inline editor link; fails_when=a code file cited only by an inline vscode:// source link (with &amp; between its parameters) is counted as unexplained; why_new=Cycle 0113 (C113-W1); seam=none (the real renderer); no_claim=that the link opens the right line
test('a code file cited only by an inline source link of the article counts as explained', async () => {
  await inProject(async (root) => {
    // Arrange
    const link = `vscode://laststance.codebook/source?root=${encodeURIComponent(root)}&amp;path=lib%2Fb.ts&amp;line=1&amp;sha256=${createHash('sha256').update(B).digest('hex')}`
    const manifest = await manifestOf(
      root,
      { 'a.ts': A, 'lib/b.ts': B },
      {
        contentHtml: `<h2 id="flow">Flow</h2><p>See <a href="${link}">b</a>.</p>`,
      },
    )

    // Act
    const outcome = await outcomeOf(manifest, root)

    // Assert
    assert.equal(outcome, 'rendered')
  })
})

// Value: protects=an agent that explains a module only through a diagram's cited nodes and edges; fails_when=a code file cited only by a diagram node or edge source is counted as unexplained; why_new=Cycle 0113 (C113-W1); seam=none (the real renderer and its diagram records); no_claim=that the diagram is meaningful
test('a code file cited only by a diagram node or an edge source counts as explained', async () => {
  await inProject(async (root) => {
    // Arrange
    const reference = (path, quote) => [
      { path, line: 1, endLine: 1, quote: quote.trim() },
    ]
    const diagram = {
      id: 'flow-diagram',
      title: 'Flow',
      caption: 'One call.',
      kind: 'flow',
      nodes: [
        {
          id: 'one',
          label: 'one',
          row: 0,
          column: 0,
          sources: reference('a.ts', A),
        },
        {
          id: 'two',
          label: 'two',
          row: 0,
          column: 1,
          sources: reference('b.ts', B),
        },
      ],
      edges: [
        {
          id: 'call',
          from: 'one',
          to: 'two',
          label: 'calls',
          kind: 'call',
          sources: reference('c.ts', B),
        },
      ],
    }
    const manifest = await manifestOf(
      root,
      { 'a.ts': A, 'b.ts': B, 'c.ts': B },
      {
        contentHtml:
          '<h2 id="flow">Flow</h2><figure data-codebook-diagram="flow-diagram"></figure>',
        diagrams: [diagram],
      },
    )

    // Act
    const outcome = await outcomeOf(manifest, root)

    // Assert
    assert.equal(outcome, 'rendered')
  })
})

// Value: protects=the owner of generated or vendored code that needs no chapter; fails_when=an exception by file or by folder prefix does not let publishing proceed, or a file outside the listed ones is let through; why_new=Cycle 0113 (C113-W1); seam=none (the real renderer); no_claim=that the reason is true
test('a code file listed under coverageExceptions by its path, and one inside a listed folder ending with a slash, need no citation', async () => {
  await inProject(async (root) => {
    // Arrange
    const files = {
      'a.ts': A,
      'gen/api.ts': B,
      'gen/deep/types.ts': B,
      'x.ts': B,
    }
    const folderException = { path: 'gen/', reason: 'Generated API client.' }
    const fileException = { path: 'x.ts', reason: 'A trivial re-export.' }
    const listedBoth = await manifestOf(
      root,
      files,
      {},
      { coverageExceptions: [folderException, fileException] },
    )
    const listedFolderOnly = await manifestOf(
      root,
      files,
      {},
      { coverageExceptions: [folderException] },
    )

    // Act
    const outcome = await outcomeOf(listedBoth, root)
    const outcomeWithoutFileException = await outcomeOf(listedFolderOnly, root)

    // Assert
    assert.deepEqual(
      [outcome, outcomeWithoutFileException],
      [
        'rendered',
        'The Wiki leaves 1 included code file unexplained: x.ts. Explain each in a page and cite it, or list it (or its folder ending with /) under coverageExceptions with the reason it needs no explanation.',
      ],
    )
  })
})

// Value: protects=a learner's Wiki of a repository full of configuration and style files; fails_when=a .json, .css or .md included source is demanded a citation, so no Wiki of such a repository could be published; why_new=Cycle 0113 (C113-W1); seam=none (the real renderer); no_claim=none
test('included configuration, style and documentation files need no citation', async () => {
  await inProject(async (root) => {
    // Arrange
    const manifest = await manifestOf(root, {
      'a.ts': A,
      'package.json': '{}\n',
      'styles/app.css': 'a { color: red; }\n',
      'README.md': '# Title\n',
    })

    // Act
    const outcome = await outcomeOf(manifest, root)

    // Assert
    assert.equal(outcome, 'rendered')
  })
})

// Value: protects=the integrity of the exception list: an agent that keeps an exception after the code moved or never gives a reason; fails_when=a stale exception, an exception without a reason or a repeated one is accepted; why_new=Cycle 0113 (C113-W1); seam=none (the real renderer); no_claim=none
test('a coverage exception that matches no included code file, one without a reason and a repeated one are refused', async () => {
  await inProject(async (root) => {
    // Arrange
    const files = { 'a.ts': A, 'b.ts': B }
    const withExceptions = (coverageExceptions) =>
      manifestOf(
        root,
        files,
        {
          sources: [
            { path: 'a.ts', line: 1 },
            { path: 'b.ts', line: 1 },
          ],
        },
        { coverageExceptions },
      )

    // Act
    const stale = await outcomeOf(
      await withExceptions([{ path: 'gone.ts', reason: 'Was generated.' }]),
      root,
    )
    const noReason = await outcomeOf(
      await withExceptions([{ path: 'b.ts', reason: '  ' }]),
      root,
    )
    const repeated = await outcomeOf(
      await withExceptions([
        { path: 'b.ts', reason: 'One.' },
        { path: 'b.ts', reason: 'Two.' },
      ]),
      root,
    )

    // Assert
    assert.deepEqual(
      [stale, noReason, repeated],
      [
        'The coverage exception for gone.ts matches no included code file; remove it.',
        'The coverage exception for b.ts needs a reason of 1–300 characters saying why that code needs no explanation.',
        'The coverage exception for b.ts is listed twice.',
      ],
    )
  })
})

/**
 * Builds the address of an inline editor source link, as an agent writes it into an article.
 * Called by the inline link tests below.
 * @param scheme - `vscode://laststance.codebook` or another spelling of the scheme and authority.
 * @param parameters - The query parameters by name; an `undefined` value leaves the parameter out.
 * @param separator - What separates the parameters (`&amp;` as in HTML, or a plain `&`).
 * @returns The address.
 * @example inlineLinkOf('vscode://laststance.codebook', { path: 'b.ts', line: '1' }, '&amp;')
 */
function inlineLinkOf(scheme, parameters, separator) {
  const pairs = Object.entries(parameters)
    .filter(([, value]) => value !== undefined)
    .map(([name, value]) => `${name}=${encodeURIComponent(value)}`)
  return `${scheme}/source?${pairs.join(separator)}`
}

/** Wraps an address in the article of the overview page. */
const articleWith = (address) =>
  `<h2 id="flow">Flow</h2><p>See <a href="${address}">b</a>.</p>`

const B_HASH = createHash('sha256').update(B).digest('hex')
const UNEXPLAINED_B =
  'The Wiki leaves 1 included code file unexplained: lib/b.ts. Explain each in a page and cite it, or list it (or its folder ending with /) under coverageExceptions with the reason it needs no explanation.'

// Value: protects=the coverage gate against an inline link the editor cannot honor (no hash, wrong hash, line past the end, line 0, other root); fails_when=such an inline link counts as citing the file; why_new=C113 review round; seam=none (the real renderer); no_claim=that a valid link explains the file well
test('an inline source link without the indexed hash, with a wrong hash, a line past the end, line 0 or another root does not cover the file', async () => {
  await inProject(async (root) => {
    // Arrange
    const scheme = 'vscode://laststance.codebook'
    const valid = { root, path: 'lib/b.ts', line: '1', sha256: B_HASH }
    const variants = {
      noHash: { ...valid, sha256: undefined },
      wrongHash: { ...valid, sha256: 'a'.repeat(64) },
      pastEnd: { ...valid, line: '3' },
      lineZero: { ...valid, line: '0' },
      otherRoot: { ...valid, root: '/elsewhere' },
    }
    const outcomes = {}

    // Act
    for (const [name, parameters] of Object.entries(variants)) {
      const manifest = await manifestOf(
        root,
        { 'a.ts': A, 'lib/b.ts': B },
        { contentHtml: articleWith(inlineLinkOf(scheme, parameters, '&amp;')) },
      )
      outcomes[name] = await outcomeOf(manifest, root)
    }

    // Assert
    assert.deepEqual(outcomes, {
      noHash: UNEXPLAINED_B,
      wrongHash: UNEXPLAINED_B,
      pastEnd: UNEXPLAINED_B,
      lineZero: UNEXPLAINED_B,
      otherRoot: UNEXPLAINED_B,
    })
  })
})

// Value: protects=an agent that writes the editor scheme in another letter case or uses cursor, devin, or antigravity-ide (including hyphenated and encoded-hyphen forms); fails_when=VSCODE://Laststance.Codebook, cursor://, devin://, or antigravity-ide:// (uppercase, tab reference, or encoded hyphen) does not count as a citation, or bare antigravity:// wrongly counts; why_new=C113 review round + Cycle 0175 Antigravity scheme; seam=none (the real renderer); no_claim=that the link opens the right line
test('inline source links across VS Code, Cursor, Devin Desktop, and Antigravity IDE (including case, tab, and encoded-hyphen forms) cover the file while bare antigravity:// does not', async () => {
  await inProject(async (root) => {
    // Arrange
    const parameters = { root, path: 'lib/b.ts', line: '1', sha256: B_HASH }
    const upperCase = await manifestOf(
      root,
      { 'a.ts': A, 'lib/b.ts': B },
      {
        contentHtml: articleWith(
          inlineLinkOf('VSCODE://Laststance.Codebook', parameters, '&amp;'),
        ),
      },
    )
    const cursor = await manifestOf(
      root,
      { 'a.ts': A, 'lib/b.ts': B },
      {
        contentHtml: articleWith(
          inlineLinkOf('cursor://laststance.codebook', parameters, '&'),
        ),
      },
    )
    const devin = await manifestOf(
      root,
      { 'a.ts': A, 'lib/b.ts': B },
      {
        contentHtml: articleWith(
          inlineLinkOf('devin://laststance.codebook', parameters, '&'),
        ),
      },
    )
    const devinTab = await manifestOf(
      root,
      { 'a.ts': A, 'lib/b.ts': B },
      {
        contentHtml: articleWith(
          inlineLinkOf('devin&#9;://laststance.codebook', parameters, '&'),
        ),
      },
    )
    const antigravity = await manifestOf(
      root,
      { 'a.ts': A, 'lib/b.ts': B },
      {
        contentHtml: articleWith(
          inlineLinkOf(
            'antigravity-ide://laststance.codebook',
            parameters,
            '&',
          ),
        ),
      },
    )
    const antigravityUpper = await manifestOf(
      root,
      { 'a.ts': A, 'lib/b.ts': B },
      {
        contentHtml: articleWith(
          inlineLinkOf(
            'ANTIGRAVITY-IDE://Laststance.Codebook',
            parameters,
            '&amp;',
          ),
        ),
      },
    )
    const antigravityEncodedHyphen = await manifestOf(
      root,
      { 'a.ts': A, 'lib/b.ts': B },
      {
        contentHtml: articleWith(
          inlineLinkOf(
            'antigravity&#45;ide://laststance.codebook',
            parameters,
            '&',
          ),
        ),
      },
    )
    const antigravityTab = await manifestOf(
      root,
      { 'a.ts': A, 'lib/b.ts': B },
      {
        contentHtml: articleWith(
          inlineLinkOf(
            'antigravity&#9;-ide://laststance.codebook',
            parameters,
            '&',
          ),
        ),
      },
    )
    const bareAntigravity = await manifestOf(
      root,
      { 'a.ts': A, 'lib/b.ts': B },
      {
        contentHtml: articleWith(
          inlineLinkOf('antigravity://laststance.codebook', parameters, '&'),
        ),
      },
    )

    // Act
    const upperCaseOutcome = await outcomeOf(upperCase, root)
    const cursorOutcome = await outcomeOf(cursor, root)
    const devinOutcome = await outcomeOf(devin, root)
    const devinTabOutcome = await outcomeOf(devinTab, root)
    const antigravityOutcome = await outcomeOf(antigravity, root)
    const antigravityUpperOutcome = await outcomeOf(antigravityUpper, root)
    const antigravityEncodedHyphenOutcome = await outcomeOf(
      antigravityEncodedHyphen,
      root,
    )
    const antigravityTabOutcome = await outcomeOf(antigravityTab, root)
    const bareAntigravityOutcome = await outcomeOf(bareAntigravity, root)

    // Assert
    assert.deepEqual(
      [
        upperCaseOutcome,
        cursorOutcome,
        devinOutcome,
        devinTabOutcome,
        antigravityOutcome,
        antigravityUpperOutcome,
        antigravityEncodedHyphenOutcome,
        antigravityTabOutcome,
      ],
      [
        'rendered',
        'rendered',
        'rendered',
        'rendered',
        'rendered',
        'rendered',
        'rendered',
        'rendered',
      ],
    )
    assert.match(
      bareAntigravityOutcome,
      /^Wiki page index\.html must link only to a relative path, a #fragment, an http, https or mailto address, or Codebook’s own /,
    )
  })
})

// Value: protects=the coverage gate reads an inline link as the editor's URI handler does: the #fragment is not part of the hash, the route is exactly /source and the link names the project root; fails_when=sha256=<hash>#L1 fails the hash check, or a /SOURCE link or a link without root (which the editor cannot open) counts as a citation; why_new=C113 /ship review (Codex P2); seam=none (the real renderer); no_claim=that the editor opens the line
test('an inline source link with a fragment covers the file; one to the /SOURCE route or without the project root does not', async () => {
  await inProject(async (root) => {
    // Arrange
    const valid = { root, path: 'lib/b.ts', line: '1', sha256: B_HASH }
    const addresses = {
      fragment: `${inlineLinkOf('vscode://laststance.codebook', valid, '&amp;')}#L1`,
      upperRoute: inlineLinkOf(
        'vscode://laststance.codebook',
        valid,
        '&amp;',
      ).replace('/source?', '/SOURCE?'),
      noRoot: inlineLinkOf(
        'vscode://laststance.codebook',
        { ...valid, root: undefined },
        '&amp;',
      ),
    }
    const outcomes = {}

    // Act
    for (const [name, address] of Object.entries(addresses)) {
      const manifest = await manifestOf(
        root,
        { 'a.ts': A, 'lib/b.ts': B },
        { contentHtml: articleWith(address) },
      )
      outcomes[name] = await outcomeOf(manifest, root)
    }

    // Assert
    assert.deepEqual(outcomes, {
      fragment: 'rendered',
      upperRoute: UNEXPLAINED_B,
      noRoot: UNEXPLAINED_B,
    })
  })
})

// Value: protects=the refusal text for a large repository; fails_when=the refusal names more or fewer than the first 40 sorted paths or loses the "and 2 more" tail; why_new=C113 review round (mutation gap); seam=none (the real renderer); no_claim=none
test('the coverage refusal names the first 40 of 42 uncited files and counts the 2 more', async () => {
  await inProject(async (root) => {
    // Arrange
    const many = Object.fromEntries(
      Array.from({ length: 42 }, (_, index) => [
        `m/f${String(index).padStart(2, '0')}.ts`,
        B,
      ]),
    )
    const manifest = await manifestOf(root, { 'a.ts': A, ...many })

    // Act
    const outcome = await outcomeOf(manifest, root)

    // Assert
    const names = Object.keys(many).slice(0, 40).join(', ')
    assert.equal(
      outcome,
      `The Wiki leaves 42 included code files unexplained: ${names}, and 2 more. Explain each in a page and cite it, or list it (or its folder ending with /) under coverageExceptions with the reason it needs no explanation.`,
    )
  })
})

// Value: protects=the exception list's reason limit; fails_when=a 300-character reason is refused or a 301-character one is accepted; why_new=C113 review round (boundary gap); seam=none (the real renderer); no_claim=none
test('a coverage exception reason of exactly 300 characters is accepted and one of 301 is refused', async () => {
  await inProject(async (root) => {
    // Arrange
    const withReason = (length) =>
      manifestOf(
        root,
        { 'a.ts': A, 'x.ts': B },
        {},
        { coverageExceptions: [{ path: 'x.ts', reason: 'r'.repeat(length) }] },
      )

    // Act
    const at300 = await outcomeOf(await withReason(300), root)
    const at301 = await outcomeOf(await withReason(301), root)

    // Assert
    assert.deepEqual(
      [at300, at301],
      [
        'rendered',
        'The coverage exception for x.ts needs a reason of 1–300 characters saying why that code needs no explanation.',
      ],
    )
  })
})

// Value: protects=the exception list's shape; fails_when=a parent-relative or absolute path or a plain string is accepted as an exception, or an exception for x.ts also covers x.tsx; why_new=C113 review round (mutation gaps); seam=none (the real renderer); no_claim=none
test('coverage exceptions with a parent-relative path, an absolute path or a string are refused, and an exception for x.ts leaves x.tsx unexplained', async () => {
  await inProject(async (root) => {
    // Arrange
    const withExceptions = (coverageExceptions) =>
      manifestOf(
        root,
        { 'a.ts': A, 'x.ts': B, 'x.tsx': B },
        {},
        { coverageExceptions },
      )

    // Act
    const parentPath = await outcomeOf(
      await withExceptions([{ path: '../x.ts', reason: 'Up.' }]),
      root,
    )
    const absolutePath = await outcomeOf(
      await withExceptions([{ path: '/abs.ts', reason: 'Abs.' }]),
      root,
    )
    const notArray = await outcomeOf(await withExceptions('gen/'), root)
    const exactMatch = await outcomeOf(
      await withExceptions([{ path: 'x.ts', reason: 'Just this file.' }]),
      root,
    )

    // Assert
    const pathSentence =
      'A coverage exception needs a relative path of an included code file, or of a folder ending with /.'
    assert.deepEqual(
      [parentPath, absolutePath, notArray, exactMatch],
      [
        pathSentence,
        pathSentence,
        'coverageExceptions must be an array of { path, reason } entries.',
        'The Wiki leaves 1 included code file unexplained: x.tsx. Explain each in a page and cite it, or list it (or its folder ending with /) under coverageExceptions with the reason it needs no explanation.',
      ],
    )
  })
})

// Value: protects=the coverage gate against an address that is no link: a commented-out one, one a code example shows as escaped text and one in an attribute other than href; fails_when=such a mention counts as citing lib/b.ts; why_new=C113 review round (CodeRabbit); seam=none (the real renderer); no_claim=none
test('a source address only in an HTML comment, in escaped code text or in a title attribute does not cover the file', async () => {
  await inProject(async (root) => {
    // Arrange
    const address = inlineLinkOf(
      'vscode://laststance.codebook',
      { root, path: 'lib/b.ts', line: '1', sha256: B_HASH },
      '&amp;',
    )
    const bodies = {
      comment: `<!-- <a href="${address}">b</a> -->`,
      escapedCode: `<code>&lt;a href="${address}"&gt;b&lt;/a&gt;</code>`,
      title: `<span title="${address}">b</span>`,
    }
    const outcomes = {}

    // Act
    for (const [name, body] of Object.entries(bodies)) {
      const manifest = await manifestOf(
        root,
        { 'a.ts': A, 'lib/b.ts': B },
        { contentHtml: `<h2 id="flow">Flow</h2><p>${body}</p>` },
      )
      outcomes[name] = await outcomeOf(manifest, root)
    }

    // Assert
    assert.deepEqual(outcomes, {
      comment: UNEXPLAINED_B,
      escapedCode: UNEXPLAINED_B,
      title: UNEXPLAINED_B,
    })
  })
})

// Value: protects=a Wiki cannot leave the repository's main script unexplained because its name has no extension (desktop-walkthrough's scripts/dw, 10,835 lines); fails_when=an indexed script without an extension owes nothing, or a LICENSE owes a citation; no_claim=a script the index leaves out (next test)
test('an indexed script without an extension must be cited or excepted, and a licence need not', async (context) => {
  // Arrange
  const root = await realpath(
    await mkdtemp(join(tmpdir(), 'codebook-wiki-coverage-')),
  )
  context.after(() => rm(root, { recursive: true, force: true }))
  const files = {
    'a.ts': 'export const a = 1;\n',
    'scripts/dw': '#!/bin/bash\necho hi\n',
    LICENSE: 'MIT License\n',
  }

  // Act
  const uncited = await outcomeOf(await manifestOf(root, files), root)
  const excepted = await outcomeOf(
    await manifestOf(
      root,
      files,
      {},
      { coverageExceptions: [{ path: 'scripts/dw', reason: 'A wrapper.' }] },
    ),
    root,
  )
  const cited = await outcomeOf(
    await manifestOf(root, files, {
      sources: [
        { path: 'a.ts', line: 1 },
        { path: 'scripts/dw', line: 2 },
      ],
    }),
    root,
  )

  // Assert
  assert.match(uncited, /leaves 1 included code file unexplained: scripts\/dw/)
  assert.equal(excepted, 'rendered')
  assert.equal(cited, 'rendered')
})

// Value: protects=the agent hears of a subsystem its index forgot; fails_when=a tracked Swift file or script that is neither indexed nor excluded is not named, or a generated, hidden, secret-named or excluded file is; no_claim=that the agent adds it
test('code that a Wiki neither indexes nor excludes is named', async (context) => {
  // Arrange
  const root = await realpath(
    await mkdtemp(join(tmpdir(), 'codebook-wiki-left-out-')),
  )
  context.after(() => rm(root, { recursive: true, force: true }))
  const manifest = await manifestOf(
    root,
    { 'a.ts': 'export const a = 1;\n' },
    {},
    { excludedPaths: ['fixtures/'] },
  )
  const repository = {
    'hud/Bar.swift': 'struct Bar {}\n',
    'scripts/dw': '#!/bin/bash\n',
    LICENSE: 'MIT License\n',
    'README.md': '# Read me\n',
    'dist/app.js': 'run()\n',
    '.github/deploy.sh': 'echo deploy\n',
    'fixtures/page.ts': 'export {}\n',
    'keys/client-secret.ts': 'export {}\n',
  }
  for (const [path, text] of Object.entries(repository)) {
    await mkdir(dirname(join(root, path)), { recursive: true })
    await writeFile(join(root, path), text)
  }

  // Links that lend a readable name to a file the question box never reads, and binaries that only look like code.
  const links = {
    'hud/Key.swift': 'keys/client-secret.ts',
    'tools/deploy': '.github/deploy.sh',
    'hud/Page.swift': 'fixtures/page.ts',
    'tools/dw': 'scripts/dw',
    'docs/notes.txt': 'hud/Bar.swift',
  }
  await mkdir(join(root, 'tools'), { recursive: true })
  await mkdir(join(root, 'docs'), { recursive: true })
  for (const [path, target] of Object.entries(links))
    await symlink(join(root, target), join(root, path))
  const binaries = {
    'lib/Data.swift': 'let a = 1\0',
    'tools/zipapp': '#!/usr/bin/env python3\nPK\0',
  }
  await mkdir(join(root, 'lib'), { recursive: true })
  for (const [path, text] of Object.entries(binaries))
    await writeFile(join(root, path), text)

  // Act
  const leftOut = await codeLeftOutOf(
    manifest,
    [
      'a.ts',
      ...Object.keys(repository),
      ...Object.keys(links),
      ...Object.keys(binaries),
    ],
    root,
  )

  // Assert
  assert.deepEqual(leftOut, ['hud/Bar.swift', 'scripts/dw', 'tools/dw'])
})

// Value: protects=the list names no file that a question refuses to read, so it can become empty; fails_when=a Latin-1 or binary file with a code extension stands in it, or a large text whose looked-at part ends inside a character is missing from it; no_claim=bytes behind the part that is looked at
test('a code file that is no UTF-8 text is not named as left out, and a large one that is stays named', async () => {
  await inProject(async (root) => {
    // Arrange
    const manifest = await manifestOf(root, { 'a.ts': A })
    const repository = {
      // Its first 256 bytes are plain ASCII.
      'Data.swift': Buffer.concat([
        Buffer.alloc(300, 0x61),
        Buffer.from([0xe9, 0x0a]),
      ]),
      'Cut.swift': Buffer.from([0x61, 0xc3]),
      'Huge.swift': Buffer.alloc(1_200_000, 0xff),
      // 1 + 4 × 300,000 bytes: every part whose length is a multiple of four ends inside a character.
      'Text.swift': `a${'😀'.repeat(300_000)}`,
    }
    for (const [path, content] of Object.entries(repository))
      await writeFile(join(root, path), content)

    // Act
    const leftOut = await codeLeftOutOf(manifest, Object.keys(repository), root)

    // Assert
    assert.deepEqual(leftOut, ['Text.swift'])
  })
})

// Value: protects=a file without an extension owes a citation and is named as left out only for its own first line; fails_when=`#` on the first line and `shellcheck shell=` on the second make it a script, which a question does not read; no_claim=other first lines
test('a second line does not make a file without an extension a script', async () => {
  await inProject(async (root) => {
    // Arrange
    const manifest = await manifestOf(root, {
      'a.ts': A,
      notes: '#\nshellcheck shell=bash\n',
      'old-notes': '#\rshellcheck shell=bash\r',
    })

    // Act
    const outcome = await outcomeOf(manifest, root)
    const leftOut = await codeLeftOutOf(
      { includedSources: [], excludedPaths: [] },
      ['notes', 'old-notes'],
      root,
    )

    // Assert
    assert.equal(outcome, 'rendered')
    assert.deepEqual(leftOut, [])
  })
})

/**
 * Runs a look at the project while another process changes it: right before the first open of a path that ends with `name`, `change` runs.
 * @param context - The test, after which `open` is the system's again.
 * @param name - The end of the opened path.
 * @param change - What replaces the entry between the look at its path and its open.
 */
function changeBeforeOpen(context, name, change) {
  const { open } = fileSystem
  let isChanged = false
  fileSystem.open = async (path, ...rest) => {
    if (!isChanged && String(path).endsWith(name)) {
      isChanged = true
      await change()
    }
    return open(path, ...rest)
  }
  syncBuiltinESMExports()
  context.after(() => {
    fileSystem.open = open
    syncBuiltinESMExports()
  })
}

// Value: protects=the publisher reads files of the project alone and never hangs, also while the working tree changes; fails_when=the file is opened by its path again after the look, so a link or a folder that took its place leads out of the project, or a named pipe holds the publish; no_claim=an entry swapped twice around the open
for (const { what, replace } of [
  {
    what: 'a link to a file outside the project',
    replace: async (root, outside) => {
      await rm(join(root, 'hud/Bar.swift'))
      await symlink(join(outside, 'Bar.swift'), join(root, 'hud/Bar.swift'))
    },
  },
  {
    what: 'a file below a folder that became a link out of the project',
    replace: async (root, outside) => {
      await rename(join(root, 'hud'), join(root, 'hud-before'))
      await symlink(outside, join(root, 'hud'))
    },
  },
  {
    what: 'a named pipe',
    replace: async (root) => {
      await rm(join(root, 'hud/Bar.swift'))
      execFileSync('mkfifo', [join(root, 'hud/Bar.swift')])
    },
  },
])
  test(`${what} that takes a code file's place before it is opened is neither read nor waited for`, async (context) => {
    // Arrange
    const [root, outside] = await Promise.all(
      ['project', 'outside'].map(async (name) =>
        realpath(await mkdtemp(join(tmpdir(), `codebook-wiki-${name}-`))),
      ),
    )
    context.after(() =>
      Promise.all(
        [root, outside].map((folder) =>
          rm(folder, { recursive: true, force: true }),
        ),
      ),
    )
    const manifest = await manifestOf(root, { 'a.ts': A })
    await mkdir(join(root, 'hud'))
    await writeFile(join(root, 'hud/Bar.swift'), 'struct Bar {}\n')
    await writeFile(join(outside, 'Bar.swift'), 'struct Outside {}\n')
    changeBeforeOpen(context, 'hud/Bar.swift', () => replace(root, outside))

    // Act
    const leftOut = codeLeftOutOf(manifest, ['hud/Bar.swift'], root)
    const answer = await Promise.race([
      leftOut,
      delay(5_000, 'still waiting', { ref: false }),
    ])
    // An open that waits for the pipe's writer ends once one opened it, so a failure ends too.
    if (answer === 'still waiting') {
      const writer = await fileSystem.open(
        join(root, 'hud/Bar.swift'),
        constants.O_RDWR | constants.O_NONBLOCK,
      )
      await writer.write('x')
      await writer.close()
      await leftOut
    }

    // Assert
    assert.deepEqual(answer, [])
  })
