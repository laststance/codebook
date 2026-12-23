import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { mkdir, mkdtemp, realpath, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'

import {
  REPOSITORY_EXCLUDED_DIRECTORIES,
  WIKI_CODE_EXTENSIONS,
} from '../constants'
import { isScriptFirstLine } from '../utils/isScriptFirstLine'
import { matchesWikiExclusion } from '../utils/matchesWikiExclusion'
import { sourceExclusion } from '../utils/sourceExclusion'
import { wikiSourceKindOf } from '../utils/wikiSourceKindOf'

import { removeTestFolder } from './utils/removeTestFolder'

/** Reads the strings of one `new Set([...])` constant of the bundled renderer, which imports nothing of the extension. */
function rendererSet(name: string): string[] {
  const renderer = readFileSync(
    join(resolve(__dirname, '../..'), 'skills/codebook/render-wiki.mjs'),
    'utf8',
  )
  const list = new RegExp(`const ${name} = new Set\\(\\[([^\\]]*)\\]\\)`).exec(
    renderer,
  )
  assert.ok(list, `${name} is missing in render-wiki.mjs`)
  return [...list[1]!.matchAll(/'([^']+)'/g)].map((match) => match[1]!)
}

// Value: protects=the question box and the freshness check know every kind of code the published pages explain, and no other; fails_when=an extension or a folder is added to one side alone; no_claim=how either side uses its list
test('the extension and the bundled renderer agree on what counts as code and on the folders that hold none', () => {
  // Arrange / Act
  const rendererExtensions = rendererSet('CODE_FILE_EXTENSIONS')
  const rendererFolders = rendererSet('NON_SOURCE_FOLDERS')

  // Assert
  assert.deepEqual([...WIKI_CODE_EXTENSIONS].sort(), rendererExtensions.sort())
  assert.deepEqual(
    [...REPOSITORY_EXCLUDED_DIRECTORIES].sort(),
    rendererFolders.sort(),
  )
})

// Value: protects=both sides take the same first lines for a script and the same paths for excluded, so the publisher never asks for a file the question box refuses; fails_when=one side drops the shellcheck form, or reads `**/fixtures`, a brace choice or a set differently; no_claim=globs outside this table
test('the extension and the bundled renderer agree on scripts and on the excluded paths of a Wiki', async (context) => {
  // Arrange
  const { codeLeftOutOf } = await import(
    pathToFileURL(
      join(resolve(__dirname, '../..'), 'skills/codebook/render-wiki.mjs'),
    ).href
  )
  const root = await realpath(
    await mkdtemp(join(tmpdir(), 'codebook-wiki-agree-')),
  )
  context.after(() => removeTestFolder(root))
  const paths = [
    'fixtures/page.ts',
    'src/fixtures/page.ts',
    'setup.test.ts',
    'src/a.test.ts',
    'packages/web/gen/api.ts',
    'src/a1.ts',
    'src/app.gen.ts',
    'examples/basic/demo.ts',
    'examples-extra/other.ts',
    'app/[id]/page.ts',
    'src/main.ts',
  ]
  const exclusions = [
    '**/fixtures',
    '**/*.test.ts',
    'packages/*/gen',
    'src/a[0-9].ts',
    'src/*.{gen,test}.ts',
    'examples/',
    'app/[id]',
    'src/ma?n.ts',
    '',
  ]
  const scripts: Record<string, string> = {
    bash: '#!/bin/bash\n',
    sourced: '# shellcheck shell=bash\n',
    prose: '# Paths on this Mac.\n',
  }
  for (const [path, text] of [
    ...paths.map((path) => [path, 'export {}\n'] as const),
    ...Object.entries(scripts),
  ]) {
    await mkdir(dirname(join(root, path)), { recursive: true })
    await writeFile(join(root, path), text)
  }

  // Act
  const byRenderer = await Promise.all(
    exclusions.map((exclusion) =>
      codeLeftOutOf(
        { includedSources: [], excludedPaths: [exclusion] },
        paths,
        root,
      ),
    ),
  )
  const scriptsByRenderer = await codeLeftOutOf(
    { includedSources: [], excludedPaths: [] },
    Object.keys(scripts),
    root,
  )

  // Assert
  assert.deepEqual(
    byRenderer,
    exclusions.map((exclusion) =>
      paths.filter((path) => !matchesWikiExclusion(path, exclusion)),
    ),
  )
  assert.deepEqual(scriptsByRenderer, ['bash', 'sourced'])
  assert.deepEqual(
    Object.values(scripts).map((text) => isScriptFirstLine(text)),
    [true, true, false],
  )
})

// Value: protects=a repository's Swift, shell and Python parts are source of its Wiki; fails_when=only TypeScript, JavaScript and Rust count; no_claim=that the file exists
test('code of every language the Wiki explains is a source, and a file without an extension waits for its first line', () => {
  // Arrange
  const paths = [
    'hud/BorderGlow.swift',
    'scripts/build.sh',
    'sounds/synth.py',
    'src/App.vue',
    'src/main.rs',
    'README.md',
    'scripts/dw',
    'scripts/gui-lock',
    'LICENSE',
    'hud/Lock.swift',
    'src/lock.go',
  ]

  // Act
  const kinds = paths.map((path) => [path, wikiSourceKindOf(path)])

  // Assert
  assert.deepEqual(kinds, [
    ['hud/BorderGlow.swift', 'source'],
    ['scripts/build.sh', 'source'],
    ['sounds/synth.py', 'source'],
    ['src/App.vue', 'source'],
    ['src/main.rs', 'source'],
    ['README.md', 'source'],
    ['scripts/dw', 'needs-first-line'],
    ['scripts/gui-lock', 'needs-first-line'],
    ['LICENSE', 'needs-first-line'],
    ['hud/Lock.swift', 'source'],
    ['src/lock.go', 'source'],
  ])
})

// Value: protects=files that can hold secrets, generated files and binaries stay out of model prompts although more languages are read; fails_when=the wider list opens a hidden, dependency, secret-named, lock or image file; no_claim=secrets inside ordinary source
test('hidden, generated, secret-named, lock and binary files stay excluded', () => {
  // Arrange
  const paths = [
    '.env',
    '.github/deploy.sh',
    'node_modules/pkg/build.sh',
    'vendor/lib.swift',
    'packages/debug/dist/debug.mjs',
    'keys/secret-token.swift',
    'config/credentials',
    'id_rsa',
    'pnpm-lock.yaml',
    'Cargo.lock',
    'docs/image.png',
    'certs/server.pem',
    'deploy/prod.env.sh',
    '../outside.swift',
  ]

  // Act
  const kinds = new Set(paths.map((path) => wikiSourceKindOf(path)))

  // Assert
  assert.deepEqual([...kinds], ['excluded'])
})

// Value: protects=live explanations accept exactly the sources they accepted; fails_when=Swift or a script becomes citable for a run Codebook cannot make; no_claim=the message of the refusal
test('sources of live explanations do not gain Swift or shell files', () => {
  // Act
  const exclusions = ['hud/BorderGlow.swift', 'scripts/build.sh', 'scripts/dw']
    // The switch of the live source catalog.
    .map((path) => sourceExclusion(path, { includeComponents: true }))

  // Assert
  assert.deepEqual(exclusions, [
    'unsupported-extension',
    'unsupported-extension',
    'unsupported-extension',
  ])
})

// Value: protects=a script is told from other files without an extension; fails_when=a sourced shell file or a CRLF script is missed, or prose counts; no_claim=which shell runs it
test('a #! line or a shellcheck shell line marks a script', () => {
  // Arrange
  const scripts = [
    '#!/bin/bash',
    '#!/usr/bin/env node\r',
    '# shellcheck shell=bash',
  ]
  const others = ['MIT License', '# Paths on this Mac.', '', ' #!/bin/bash']

  // Act / Assert
  assert.deepEqual(scripts.map(isScriptFirstLine), [true, true, true])
  assert.deepEqual(others.map(isScriptFirstLine), [false, false, false, false])
})
