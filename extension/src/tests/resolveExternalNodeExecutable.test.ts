import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { test } from 'node:test'

import { StudyError } from '../errors'
import { nodeFailureSentenceOf } from '../utils/nodeFailureSentenceOf'
import type * as ResolveExternalNodeExecutableModule from '../utils/resolveExternalNodeExecutable'

import { loadModule } from './utils/loadModule'

test('Cursor bridge accepts only an absolute external Node 24 executable', async () => {
  // Arrange
  const electronExecutable = '/Applications/Cursor.app/Contents/MacOS/Cursor'
  const responses = [
    { version: '24.21.0', executable: '/opt/homebrew/bin/node' },
    { version: '22.16.0', executable: '/opt/homebrew/bin/node' },
    { version: '24.21.0', executable: electronExecutable },
    { version: '24.21.0', executable: 'node' },
    { version: 'unknown', executable: '/opt/homebrew/bin/node' },
  ]
  const module = await loadModule<typeof ResolveExternalNodeExecutableModule>(
    resolve(__dirname, '../utils/resolveExternalNodeExecutable.js'),
    {
      'node:util': {
        promisify: () => async () => ({
          stdout: JSON.stringify(responses.shift()),
        }),
      },
    },
    { process: { execPath: electronExecutable } },
  )
  // Act / Assert
  assert.equal(
    await module.resolveExternalNodeExecutable('node'),
    '/opt/homebrew/bin/node',
  )
  await assert.rejects(
    module.resolveExternalNodeExecutable('node'),
    /external Node.js >=24/,
  )
  await assert.rejects(
    module.resolveExternalNodeExecutable('node'),
    /not Electron/,
  )
  await assert.rejects(module.resolveExternalNodeExecutable('node'), /absolute/)
  await assert.rejects(
    module.resolveExternalNodeExecutable('node'),
    /external Node.js >=24/,
  )
})

// protects=the node-server start journal names the Node that ran the server: the resolver returns the verified path with its version; fails_when=the version is dropped or a refused Node still resolves; no_claim=the launcher's journal
test('a node-server run resolves its external Node with the version it records, and refuses Node below 24', async () => {
  // Arrange
  const responses = [
    { version: '26.10.0', executable: '/opt/homebrew/bin/node' },
    { version: '22.16.0', executable: '/opt/homebrew/bin/node' },
  ]
  const module = await loadModule<typeof ResolveExternalNodeExecutableModule>(
    resolve(__dirname, '../utils/resolveExternalNodeExecutable.js'),
    {
      'node:util': {
        promisify: () => async () => ({
          stdout: JSON.stringify(responses.shift()),
        }),
      },
    },
    { process: { execPath: '/Applications/Code.app/Contents/MacOS/Electron' } },
  )
  // Act
  const resolved = await module.resolveExternalNode('node')
  const refused = module.resolveExternalNode('node')
  // Assert
  assert.deepEqual(resolved, {
    version: '26.10.0',
    executable: '/opt/homebrew/bin/node',
  })
  await assert.rejects(refused, /external Node.js >=24/)
})

// Value: protects=a busy computer: a Node that is there and late is asked again, and when it stays silent the learner reads that, not that they have no Node; fails_when=a start refuses with "configure Node" or "it is none" on a computer whose Node is right; seam=execFile, whose timeout is given as Node reports it; no_claim=how long a real start takes
test('a Node that answers late is asked again, and one that stays silent is told as slow, never as missing', async () => {
  // Arrange
  const late = Object.assign(new Error('Command failed'), { killed: true })
  const answers: (Error | { stdout: string })[] = [
    late,
    { stdout: '{"version":"24.24.0","executable":"/opt/homebrew/bin/node"}' },
    late,
    late,
    late,
    Object.assign(new Error('spawn node ENOENT'), { code: 'ENOENT' }),
  ]
  const module = await loadModule<typeof ResolveExternalNodeExecutableModule>(
    resolve(__dirname, '../utils/resolveExternalNodeExecutable.js'),
    {
      'node:util': {
        promisify: () => async () => {
          const answer = answers.shift()
          if (answer instanceof Error) throw answer
          return answer
        },
      },
    },
    { process: { execPath: '/Applications/Code.app/Contents/MacOS/Electron' } },
  )
  // Act
  const resolved = await module.resolveExternalNode('node')
  const messages: string[] = []
  for (const attempts of [undefined, 1, undefined])
    await module
      .resolveExternalNode('node', attempts)
      .catch((error: Error) => messages.push(error.message))
  // Assert
  assert.equal(resolved.version, '24.24.0')
  const slow =
    'Node.js is installed, but did not answer within 5 s: the machine is busy. No setting is wrong. Try again in a moment.'
  assert.deepEqual(messages, [slow, slow, 'spawn node ENOENT'])
  assert.deepEqual(answers, [])
  // The setup of a chat has a sentence of its own for a Node that is not there.
  const missing = 'Codebook found no Node.js 24 or later.'
  assert.equal(
    nodeFailureSentenceOf(
      new StudyError('PREREQUISITE_MISSING', slow),
      missing,
    ),
    slow,
  )
  assert.equal(
    nodeFailureSentenceOf(new Error('spawn node ENOENT'), missing),
    missing,
  )
})
