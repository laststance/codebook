import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'

import { StudyError } from '../errors'
import { sourceRangeOf } from '../utils/sourceRangeOf'

import { repositoryHarness } from './utils/repositoryHarness'

// A repository's commands often have no extension; without this none of them can be cited, so none can be explained.
test('Bash files are sources by their extension or their first line, and other files without an extension are not', async (context) => {
  // Arrange
  const { sources, track } = await repositoryHarness(context)
  await track('scripts/check', '#!/usr/bin/env bash\necho a\n')
  await track('scripts/gui-lock', '# shellcheck shell=bash\nlock() { :; }\n')
  await track('scripts/build.sh', 'echo b\n')
  await track('scripts/serve', '#!/usr/bin/env node\n')
  await track('LICENSE', 'MIT License\n')
  await track('scripts/api-secrets', '#!/bin/bash\n')

  // Act
  const page = await sources.list()

  // Assert
  assert.deepEqual(page.files, [
    'scripts/build.sh',
    'scripts/check',
    'scripts/gui-lock',
  ])
  assert.deepEqual(page.excluded, {
    'sensitive-name': 1,
    'unsupported-extension': 2,
  })
})

// The catalog remembers what a file is; a file that becomes a script must not stay hidden, nor the other way round.
test('a file whose first line changes is judged again', async (context) => {
  // Arrange
  const { sources, track, directory } = await repositoryHarness(context)
  await track('tool', 'not a script yet\n')
  const before = await sources.list()

  // Act
  await writeFile(join(directory, 'tool'), '#!/bin/bash\necho a script now\n')
  const after = await sources.list()

  // Assert
  assert.deepEqual([before.files, after.files], [[], ['tool']])
})

// One Bash tool can be larger than the bound of every other language; its citation has to work all the same.
test('a Bash source may be longer than a TypeScript one, and both have a bound', async (context) => {
  // Arrange
  const { sources, track } = await repositoryHarness(context)
  const long = `#!/bin/bash\n${'# padding of a long script\n'.repeat(20_000)}`
  await track('scripts/tool', long)
  await track('scripts/huge', `${long}${long}`)
  await track('src/long.ts', '// padding of a long file\n'.repeat(20_000))

  // Act
  const tool = await sources.read('scripts/tool')
  const refusals = await Promise.all(
    ['scripts/huge', 'src/long.ts'].map((path) =>
      sources.read(path).catch((error: Error) => error.message),
    ),
  )

  // Assert
  assert.equal(tool.lineCount, 20_002)
  assert.deepEqual(refusals, [
    'Source exceeds 1048576 bytes: scripts/huge',
    'Source exceeds 262144 bytes: src/long.ts',
  ])
})

// A chat that gets 600 KB in one answer loses its context; one that gets a range with wrong numbers declares a wrong stop.
test('a long source is answered in ranges of its lines', () => {
  // Arrange
  const source = {
    path: 'scripts/tool',
    text: 'x'.repeat(300_000),
    lineCount: 5_000,
  }
  const asked = (range: { startLine?: number; endLine?: number }): unknown => {
    try {
      return sourceRangeOf(source, range)
    } catch (error) {
      assert.ok(error instanceof StudyError)
      return `${error.code}: ${error.message}`
    }
  }

  // Act
  const answers = [
    asked({}),
    asked({ startLine: 40 }),
    asked({ startLine: 4_900 }),
    asked({ startLine: 10, endLine: 12 }),
    asked({ startLine: 1, endLine: 2_001 }),
    asked({ startLine: 4_999, endLine: 5_001 }),
  ]

  // Assert
  assert.deepEqual(answers, [
    'LIMIT_EXCEEDED: scripts/tool has 300000 bytes in 5000 lines, more than one answer gives. Find the lines you need with your own search, then read them with codebook_source, startLine and endLine (at most 2000 lines).',
    { startLine: 40, endLine: 2_039 },
    { startLine: 4_900, endLine: 5_000 },
    { startLine: 10, endLine: 12 },
    'LIMIT_EXCEEDED: Lines 1 to 2001 are more than the 2000 one answer gives. Read them in parts.',
    'INVALID_REFERENCE: scripts/tool has 5000 lines, so it has no lines 4999 to 5001.',
  ])
})
