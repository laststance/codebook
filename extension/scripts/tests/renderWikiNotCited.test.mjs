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
 * Called by every test of this file.
 * @param root - The project folder.
 * @param files - File text by relative path; every one is an included source.
 * @param pageOverrides - Fields of the overview page that replace the defaults (`sources`, `contentHtml`, `diagrams`).
 * @param manifestOverrides - Fields of the manifest that replace the defaults (`excludedPaths`).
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
 * Renders a manifest and answers what it says of code files no page cites.
 * Called by the tests below; a refusal of the renderer fails them.
 * @param manifest - The manifest to render.
 * @param root - The project folder.
 * @returns `{ count, folders }`, or undefined when every code file is cited.
 * @example await notCitedIn(manifest, root) // => { count: 1, folders: [{ folder: 'lib', count: 1 }] }
 */
async function notCitedIn(manifest, root) {
  const { notCited } = await renderWikiPages(manifest, {
    projectRoot: root,
    outputDirectory: join(root, '.codebook/wiki'),
  })
  return notCited
}

/**
 * Runs a test body in a fresh real project folder and removes it afterwards.
 * Called by every test below.
 * @param body - The test body, given the folder.
 * @example await inProject(async (root) => {})
 */
async function inProject(body) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), 'codebook-not-cited-')),
  )
  try {
    await body(root)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

const A = 'export const a = 1;\n'
const B = 'export const b = 2;\n'

// Value: protects=the learner and the agent who want to know what a Wiki does not explain: the files are counted and their folder is named, and the Wiki is accepted; fails_when=an uncited code file refuses the Wiki or is not counted; seam=none (the real renderer); no_claim=that the agent explains it
test('a Wiki that cites one of two code files is rendered and names the folder of the other one', async () => {
  await inProject(async (root) => {
    // Arrange
    const manifest = await manifestOf(root, {
      'a.ts': A,
      'app/login/page.tsx': B,
    })

    // Act
    const notCited = await notCitedIn(manifest, root)

    // Assert
    assert.deepEqual(notCited, {
      count: 1,
      folders: [{ folder: 'app', count: 1 }],
    })
  })
})

// Value: protects=an answer short enough to read that still leads to the code: a subsystem no page cites is one name with its number, and a folder with a cited file never reads as if nobody cited it; fails_when=each folder below an uncited one is listed too, a folder is named above a cited file, a style sheet counts as code, a file at the root is lost, or the largest folder is not first; seam=none (the real renderer); no_claim=none
test('each uncited file counts once, in the highest folder without a cited file, and the largest folder comes first', async () => {
  await inProject(async (root) => {
    // Arrange
    const manifest = await manifestOf(
      root,
      {
        'a.ts': A,
        'main.ts': B,
        'src/index.ts': A,
        'src/helper.ts': B,
        'src/queue/push.ts': B,
        'src/queue/retry/delay.ts': B,
        'src/queue/retry/limit.ts': B,
        'src/view/README.md': '# View\n',
        'src/view/list.ts': B,
        'src/view/list.css': 'a { color: red; }\n',
        'tools/build/run.sh': 'echo build\n',
        'tools/release.sh': 'echo release\n',
      },
      {
        sources: [
          { path: 'a.ts', line: 1 },
          { path: 'src/index.ts', line: 1 },
          { path: 'src/view/README.md', line: 1 },
        ],
      },
    )

    // Act
    const notCited = await notCitedIn(manifest, root)

    // Assert
    assert.deepEqual(notCited, {
      count: 8,
      folders: [
        { folder: 'src/queue', count: 3 },
        { folder: 'tools', count: 2 },
        { folder: '(root)', count: 1 },
        { folder: 'src', count: 1 },
        { folder: 'src/view', count: 1 },
      ],
    })
  })
})

// Value: protects=the chat's answer in a repository of many packages, which stays short and still tells the whole number; fails_when=more than 20 folders are listed or the count is that of the listed ones; seam=none (the real renderer); no_claim=none
test('of 23 folders no page cites the answer names 20 and counts the files of all', async () => {
  await inProject(async (root) => {
    // Arrange
    const many = Object.fromEntries(
      Array.from({ length: 23 }, (_, index) => [
        `part-${String(index + 1).padStart(2, '0')}/index.ts`,
        B,
      ]),
    )
    const manifest = await manifestOf(root, { 'a.ts': A, ...many })

    // Act
    const { count, folders } = await notCitedIn(manifest, root)

    // Assert
    assert.equal(count, 23)
    assert.equal(folders.length, 20)
    assert.deepEqual(
      [folders[0], folders[19]],
      [
        { folder: 'part-01', count: 1 },
        { folder: 'part-20', count: 1 },
      ],
    )
  })
})

// Value: protects=an agent that explains a module in prose and cites it with an inline editor link; fails_when=a code file cited only by an inline vscode:// source link (with &amp; between its parameters) counts as not cited; seam=none (the real renderer); no_claim=that the link opens the right line
test('a code file cited only by an inline source link of the article counts as cited', async () => {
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
    const notCited = await notCitedIn(manifest, root)

    // Assert
    assert.equal(notCited, undefined)
  })
})

// Value: protects=an agent that explains a module only through a diagram's cited nodes and edges; fails_when=a code file cited only by a diagram node or edge source counts as not cited; seam=none (the real renderer and its diagram records); no_claim=that the diagram is meaningful
test('a code file cited only by a diagram node or an edge source counts as cited', async () => {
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
    const notCited = await notCitedIn(manifest, root)

    // Assert
    assert.equal(notCited, undefined)
  })
})

// Value: protects=a learner's Wiki of a repository full of configuration and style files; fails_when=a .json, .css or .md included source is counted as code no page cites; seam=none (the real renderer); no_claim=none
test('configuration, style and documentation files that no page cites are not named', async () => {
  await inProject(async (root) => {
    // Arrange
    const manifest = await manifestOf(root, {
      'a.ts': A,
      'package.json': '{}\n',
      'styles/app.css': 'a { color: red; }\n',
      'README.md': '# Title\n',
    })

    // Act
    const notCited = await notCitedIn(manifest, root)

    // Assert
    assert.equal(notCited, undefined)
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
/** What the answer says while no page cites lib/b.ts. */
const B_NOT_CITED = { count: 1, folders: [{ folder: 'lib', count: 1 }] }

// Value: protects=the reader who takes the link beside a sentence as its proof: a link that would open another place, or nothing, never reaches a published page, and the chat learns at once what to correct; fails_when=one of these links is published, or the refusal does not name the page, the path, the line and what is wrong; seam=none (the real renderer); no_claim=that a right line proves its sentence
test('a source link of an article that does not open its line refuses the Wiki, named with its page, path, line and what is wrong', async () => {
  await inProject(async (root) => {
    // Arrange
    const valid = { root, path: 'lib/b.ts', line: '1', sha256: B_HASH }
    const links = [
      { ...valid, path: 'lib/gone.ts' },
      { ...valid, sha256: 'a'.repeat(64) },
      { ...valid, sha256: undefined },
      { ...valid, line: '9' },
      { ...valid, line: '0' },
      { ...valid, line: undefined },
      { ...valid, root: '/elsewhere', line: '2' },
      valid,
    ]
    const manifest = await manifestOf(
      root,
      { 'a.ts': A, 'lib/b.ts': B },
      {
        contentHtml: links
          .map((link) =>
            articleWith(
              inlineLinkOf('vscode://laststance.codebook', link, '&amp;'),
            ).replace(' id="flow"', ''),
          )
          .join('')
          .replace('<h2>', '<h2 id="flow">'),
      },
    )

    // Act
    const refusal = await notCitedIn(manifest, root).catch(
      (error) => error.message,
    )

    // Assert
    assert.equal(
      refusal,
      [
        '6 source links of articles do not open the cited line. Read the source again and correct:',
        '- index.html → lib/gone.ts:1: the Wiki does not index this file',
        '- index.html → lib/b.ts:1: its sha256 is not that of the indexed file, so the line may have moved',
        '- index.html → lib/b.ts:9: the file has 2 lines',
        '- index.html → lib/b.ts:0: its line is no whole number from 1',
        '- index.html → lib/b.ts:(no line): its line is no whole number from 1',
        `- index.html → lib/b.ts:2: its root is not this project, ${root}`,
      ].join('\n'),
    )
  })
})

// Value: protects=a refusal short enough to read when a script wrote every link of a Wiki wrong; fails_when=more than ten links are named or the rest is not counted; seam=none (the real renderer); no_claim=none
test('of twelve wrong source links the refusal names ten and counts the other two', async () => {
  await inProject(async (root) => {
    // Arrange
    const manifest = await manifestOf(
      root,
      { 'a.ts': A },
      {
        contentHtml: `<h2 id="flow">Flow</h2>${Array.from(
          { length: 12 },
          (_, index) =>
            `<p><a href="${inlineLinkOf('vscode://laststance.codebook', { root, path: `lib/part-${index + 1}.ts`, line: '1', sha256: B_HASH }, '&amp;')}">x</a></p>`,
        ).join('')}`,
      },
    )

    // Act
    const refusal = await notCitedIn(manifest, root).catch(
      (error) => error.message,
    )

    // Assert
    const lines = refusal.split('\n')
    assert.equal(lines.length, 12)
    assert.match(lines[0], /^12 source links of articles do not open/)
    assert.match(lines[10], /lib\/part-10\.ts:1: /)
    assert.equal(lines[11], '- and 2 more')
  })
})

// Value: protects=an agent that writes the editor scheme in another letter case or names Cursor, Devin Desktop or Antigravity, also with a character reference in the scheme; fails_when=one of these addresses, which each editor opens, does not count as a citation, or a bare antigravity:// address, which opens nothing of Codebook, is accepted; seam=none (the real renderer); no_claim=that the editor opens it
test('an inline source link of each editor cites the file in every spelling a browser reads as the same address, and a bare antigravity:// link is refused', async () => {
  await inProject(async (root) => {
    // Arrange
    const manifestLinking = (scheme) =>
      manifestOf(
        root,
        { 'a.ts': A, 'lib/b.ts': B },
        {
          contentHtml: articleWith(
            inlineLinkOf(
              scheme,
              { root, path: 'lib/b.ts', line: '1', sha256: B_HASH },
              '&amp;',
            ),
          ),
        },
      )
    const answers = {}

    // Act
    for (const scheme of [
      'VSCODE://Laststance.Codebook',
      'cursor://laststance.codebook',
      'devin://laststance.codebook',
      'devin&#9;://laststance.codebook',
      'antigravity-ide://laststance.codebook',
      'ANTIGRAVITY-IDE://Laststance.Codebook',
      'antigravity&#45;ide://laststance.codebook',
      'antigravity&#9;-ide://laststance.codebook',
    ])
      answers[scheme] = await notCitedIn(await manifestLinking(scheme), root)
    const bareAntigravity = notCitedIn(
      await manifestLinking('antigravity://laststance.codebook'),
      root,
    )

    // Assert
    assert.deepEqual(answers, {
      'VSCODE://Laststance.Codebook': undefined,
      'cursor://laststance.codebook': undefined,
      'devin://laststance.codebook': undefined,
      'devin&#9;://laststance.codebook': undefined,
      'antigravity-ide://laststance.codebook': undefined,
      'ANTIGRAVITY-IDE://Laststance.Codebook': undefined,
      'antigravity&#45;ide://laststance.codebook': undefined,
      'antigravity&#9;-ide://laststance.codebook': undefined,
    })
    await assert.rejects(
      bareAntigravity,
      /^Error: Wiki page index\.html must link only to a relative path, a #fragment, an http, https or mailto address, or Codebook’s own /,
    )
  })
})

// Value: protects=the answer reads an inline link as the editor's URI handler does: the #fragment is not part of the hash and the route is exactly /source; fails_when=sha256=<hash>#L1 fails the hash check, or a /SOURCE link, which the editor cannot open, counts as a citation; seam=none (the real renderer); no_claim=none
test('an inline source link with a fragment cites the file, and one to the /SOURCE route does not', async () => {
  await inProject(async (root) => {
    // Arrange
    const address = inlineLinkOf(
      'vscode://laststance.codebook',
      { root, path: 'lib/b.ts', line: '1', sha256: B_HASH },
      '&amp;',
    )
    const files = { 'a.ts': A, 'lib/b.ts': B }
    const withFragment = await manifestOf(root, files, {
      contentHtml: articleWith(`${address}#L1`),
    })
    const upperRoute = await manifestOf(root, files, {
      contentHtml: articleWith(address.replace('/source?', '/SOURCE?')),
    })

    // Act
    const answers = [
      await notCitedIn(withFragment, root),
      await notCitedIn(upperRoute, root),
    ]

    // Assert
    assert.deepEqual(answers, [undefined, B_NOT_CITED])
  })
})

// Value: protects=the answer's truth against an address that is no link: a commented-out one, one a code example shows as escaped text and one in an attribute other than href; fails_when=such a mention counts as citing lib/b.ts; seam=none (the real renderer); no_claim=none
test('a source address only in an HTML comment, in escaped code text or in a title attribute cites nothing', async () => {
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
    const answers = {}

    // Act
    for (const [name, body] of Object.entries(bodies)) {
      const manifest = await manifestOf(
        root,
        { 'a.ts': A, 'lib/b.ts': B },
        { contentHtml: `<h2 id="flow">Flow</h2><p>${body}</p>` },
      )
      answers[name] = await notCitedIn(manifest, root)
    }

    // Assert
    assert.deepEqual(answers, {
      comment: B_NOT_CITED,
      escapedCode: B_NOT_CITED,
      title: B_NOT_CITED,
    })
  })
})

// Value: protects=the learner of a repository whose main script has no extension: the answer says that no page cites it; fails_when=an indexed script without an extension is not counted as code, or a licence is; no_claim=a script the index leaves out (next test)
test('an indexed script without an extension that no page cites is named, and a licence is not', async () => {
  await inProject(async (root) => {
    // Arrange
    const files = {
      'a.ts': A,
      'scripts/build': '#!/bin/bash\necho hi\n',
      LICENSE: 'MIT License\n',
    }

    // Act
    const uncited = await notCitedIn(await manifestOf(root, files), root)
    const cited = await notCitedIn(
      await manifestOf(root, files, {
        sources: [
          { path: 'a.ts', line: 1 },
          { path: 'scripts/build', line: 2 },
        ],
      }),
      root,
    )

    // Assert
    assert.deepEqual(uncited, {
      count: 1,
      folders: [{ folder: 'scripts', count: 1 }],
    })
    assert.equal(cited, undefined)
  })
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
    'overlay/Bar.swift': 'struct Bar {}\n',
    'scripts/build': '#!/bin/bash\n',
    LICENSE: 'MIT License\n',
    'README.md': '# Read me\n',
    'node_modules/pkg/app.js': 'run()\n',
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
    'overlay/Key.swift': 'keys/client-secret.ts',
    'tools/deploy': '.github/deploy.sh',
    'overlay/Page.swift': 'fixtures/page.ts',
    'tools/build': 'scripts/build',
    'docs/notes.txt': 'overlay/Bar.swift',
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
  assert.deepEqual(leftOut, [
    'overlay/Bar.swift',
    'scripts/build',
    'tools/build',
  ])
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

// Value: protects=a file without an extension counts as code only for its own first line; fails_when=`#` on the first line and `shellcheck shell=` on the second make it a script, which a question does not read; no_claim=other first lines
test('a second line does not make a file without an extension a script', async () => {
  await inProject(async (root) => {
    // Arrange
    const manifest = await manifestOf(root, {
      'a.ts': A,
      notes: '#\nshellcheck shell=bash\n',
      'old-notes': '#\rshellcheck shell=bash\r',
    })

    // Act
    const notCited = await notCitedIn(manifest, root)
    const leftOut = await codeLeftOutOf(
      { includedSources: [], excludedPaths: [] },
      ['notes', 'old-notes'],
      root,
    )

    // Assert
    assert.equal(notCited, undefined)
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
      await rm(join(root, 'overlay/Bar.swift'))
      await symlink(join(outside, 'Bar.swift'), join(root, 'overlay/Bar.swift'))
    },
  },
  {
    what: 'a file below a folder that became a link out of the project',
    replace: async (root, outside) => {
      await rename(join(root, 'overlay'), join(root, 'overlay-before'))
      await symlink(outside, join(root, 'overlay'))
    },
  },
  {
    what: 'a named pipe',
    replace: async (root) => {
      await rm(join(root, 'overlay/Bar.swift'))
      execFileSync('mkfifo', [join(root, 'overlay/Bar.swift')])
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
    await mkdir(join(root, 'overlay'))
    await writeFile(join(root, 'overlay/Bar.swift'), 'struct Bar {}\n')
    await writeFile(join(outside, 'Bar.swift'), 'struct Outside {}\n')
    changeBeforeOpen(context, 'overlay/Bar.swift', () => replace(root, outside))

    // Act
    const leftOut = codeLeftOutOf(manifest, ['overlay/Bar.swift'], root)
    const answer = await Promise.race([
      leftOut,
      delay(5_000, 'still waiting', { ref: false }),
    ])
    // An open that waits for the pipe's writer ends once one opened it, so a failure ends too.
    if (answer === 'still waiting') {
      const writer = await fileSystem.open(
        join(root, 'overlay/Bar.swift'),
        constants.O_RDWR | constants.O_NONBLOCK,
      )
      await writer.write('x')
      await writer.close()
      await leftOut
    }

    // Assert
    assert.deepEqual(answer, [])
  })
