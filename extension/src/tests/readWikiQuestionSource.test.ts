import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, realpath, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test, type TestContext } from 'node:test'

import { readWikiQuestionSource } from '../utils/readWikiQuestionSource'

import { removeTestFolder } from './utils/removeTestFolder'

const sha256 = (bytes: string | Buffer): string =>
  createHash('sha256').update(bytes).digest('hex')

/** Makes a repository folder and a function that writes a file into it and names it as the Wiki's manifest does. */
async function repository(context: TestContext) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'codebook-wiki-q-')))
  context.after(() => removeTestFolder(root))
  const indexed = async (path: string, content: string | Buffer) => {
    await mkdir(dirname(join(root, path)), { recursive: true })
    await writeFile(join(root, path), content)
    return { path, sha256: sha256(content) }
  }
  return { root, indexed }
}

// Value: protects=a question reads a long script without an extension (desktop-walkthrough's scripts/dw is 630,476 bytes); fails_when=the old 131,072-byte limit or the missing extension leaves it out, or a CR stays on its lines; no_claim=how its lines are chosen
test('a script without an extension is read up to one mebibyte', async (context) => {
  // Arrange
  const { root, indexed } = await repository(context)
  const head = '#!/bin/bash\r\necho step\r\n'
  const text = head + 'x'.repeat(1_048_576 - head.length)
  const source = await indexed('scripts/dw', text)

  // Act
  const read = await readWikiQuestionSource(root, source)

  // Assert
  assert.equal(read.kind, 'ok')
  assert.deepEqual(read.kind === 'ok' && read.lines.slice(0, 2), [
    '#!/bin/bash',
    'echo step',
  ])
})

// Value: protects=no prompt holds a licence, a binary, a broken text or an oversized file although the manifest lists it; fails_when=any of them is offered; no_claim=that the publisher refuses to index them
test('a file that is no script, no text or too large is left out', async (context) => {
  // Arrange
  const { root, indexed } = await repository(context)
  const sources = [
    await indexed('LICENSE', 'MIT License\n'),
    await indexed('bin/tool', Buffer.from('#!/bin/bash\r\n\0\x01\x02')),
    await indexed('hud/Broken.swift', Buffer.from([0x66, 0xff, 0xfe, 0x0a])),
    await indexed('scripts/huge.sh', Buffer.alloc(1_048_577, 0x61)),
  ]

  // Act
  const reads = await Promise.all(
    sources.map((source) => readWikiQuestionSource(root, source)),
  )

  // Assert
  assert.deepEqual(reads, [
    { kind: 'skip' },
    { kind: 'skip' },
    { kind: 'skip' },
    { kind: 'skip' },
  ])
})

// Value: protects=notes without an extension stay out of a model prompt; fails_when=`#` on the first line and `shellcheck shell=` on the second make a script of them, with a lone carriage return between the lines too; no_claim=how other tools read a carriage return
test('a second line does not make a file without an extension a script', async (context) => {
  // Arrange
  const { root, indexed } = await repository(context)
  const sources = [
    await indexed('notes', '#\nshellcheck shell=bash\n'),
    await indexed('old-notes', '#\rshellcheck shell=bash\r'),
  ]

  // Act
  const reads = await Promise.all(
    sources.map((source) => readWikiQuestionSource(root, source)),
  )

  // Assert
  assert.deepEqual(reads, [{ kind: 'skip' }, { kind: 'skip' }])
})

// Value: protects=a source saved after the Wiki was generated is told as changed, never quoted under the old hash; fails_when=the text of another version is returned; no_claim=the reader's freshness notice
test('a source that changed since the generation is reported as changed', async (context) => {
  // Arrange
  const { root, indexed } = await repository(context)
  const source = await indexed('hud/Bar.swift', 'struct Bar {}\n')
  await writeFile(join(root, 'hud/Bar.swift'), 'struct Bar { var x = 1 }\n')

  // Act
  const read = await readWikiQuestionSource(root, source)

  // Assert
  assert.deepEqual(read, { kind: 'changed' })
})

// Value: protects=a link cannot carry a hidden or outside file into a prompt, and a pipe cannot hold a question; fails_when=the link's own name decides, or the read waits; no_claim=links on Windows
test('a link to a hidden or outside file and a named pipe are never read', async (context) => {
  // Arrange
  const { root, indexed } = await repository(context)
  const outside = await repository(context)
  const secret = await indexed('.env', '#!DEMO=1\n')
  const foreign = await outside.indexed('tool', '#!/bin/sh\n')
  await mkdir(join(root, 'scripts'))
  await symlink(join(root, '.env'), join(root, 'scripts/env-link'))
  await symlink(join(outside.root, 'tool'), join(root, 'scripts/outside'))
  execFileSync('mkfifo', [join(root, 'scripts/pipe')])

  // Act
  const hidden = await readWikiQuestionSource(root, {
    path: 'scripts/env-link',
    sha256: secret.sha256,
  })
  const pipe = await readWikiQuestionSource(root, {
    path: 'scripts/pipe',
    sha256: sha256(''),
  })

  // Assert
  assert.deepEqual(hidden, { kind: 'skip' })
  assert.deepEqual(pipe, { kind: 'skip' })
  await assert.rejects(
    readWikiQuestionSource(root, {
      path: 'scripts/outside',
      sha256: foreign.sha256,
    }),
    /outside the opened project/,
  )
})
