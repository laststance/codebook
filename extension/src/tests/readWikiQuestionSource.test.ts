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

// Protects: a question about any text file the Wiki indexes, a long script, a schema and a licence among them.
test('an indexed text file of any kind is read, up to one mebibyte', async (context) => {
  // Arrange
  const { root, indexed } = await repository(context)
  const head = '#!/bin/bash\r\necho step\r\n'
  const text = head + 'x'.repeat(1_048_576 - head.length)
  const source = await indexed('scripts/check', text)
  const others = [
    await indexed('db/schema.sql', 'create table doors (id int);'),
    await indexed('LICENSE', 'MIT License'),
  ]

  // Act
  const read = await readWikiQuestionSource(root, source)
  const otherReads = await Promise.all(
    others.map((other) => readWikiQuestionSource(root, other)),
  )

  // Assert
  assert.equal(read.kind, 'ok')
  assert.deepEqual(read.kind === 'ok' && read.lines.slice(0, 2), [
    '#!/bin/bash',
    'echo step',
  ])
  assert.deepEqual(otherReads, [
    { kind: 'ok', lines: ['create table doors (id int);'] },
    { kind: 'ok', lines: ['MIT License'] },
  ])
})

// Value: protects=no prompt holds a secret, a binary, a broken text or an oversized file although the manifest lists it; fails_when=any of them is offered; no_claim=that the publisher refuses to index them
test('a file that can hold a secret or is no text is left out, and one that is too large is told apart', async (context) => {
  // Arrange
  const { root, indexed } = await repository(context)
  const sources = [
    await indexed('deploy/prod.env', 'TOKEN=1\n'),
    await indexed('bin/tool', Buffer.from('#!/bin/bash\r\n\0\x01\x02')),
    await indexed(
      'overlay/Broken.swift',
      Buffer.from([0x66, 0xff, 0xfe, 0x0a]),
    ),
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
    { kind: 'too-large' },
  ])
})

// Value: protects=a source saved after the Wiki was generated is told as changed, never quoted under the old hash; fails_when=the text of another version is returned; no_claim=the reader's freshness notice
test('a source that changed since the generation is reported as changed', async (context) => {
  // Arrange
  const { root, indexed } = await repository(context)
  const source = await indexed('overlay/Bar.swift', 'struct Bar {}\n')
  await writeFile(join(root, 'overlay/Bar.swift'), 'struct Bar { var x = 1 }\n')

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
