import assert from 'node:assert/strict'
import { test } from 'node:test'

import { mochaCommandPicks, readMochaCommand } from '../utils/readMochaCommand'

const PROGRAM = '/repo/node_modules/mocha/lib/cli/cli.js'

test('the options by which a project chooses tests leave its Mocha command, in both ways Mocha writes them', () => {
  // Arrange
  const behind = [
    '--import=tsx',
    PROGRAM,
    'test/unit',
    '--fgrep',
    'adds',
    '--ignore',
    '**/slow/**',
    '--extension',
    'ts',
    '--ui',
    'bdd',
  ]
  const together = [
    '--import=tsx',
    PROGRAM,
    'test/unit',
    '--fgrep=adds',
    '--ignore=**/slow/**',
    '--extension=ts',
    '--ui=bdd',
  ]

  // Act / Assert
  assert.deepEqual(readMochaCommand(JSON.stringify(behind)), {
    nodeArguments: ['--import=tsx'],
    program: PROGRAM,
    options: ['--ui', 'bdd'],
    files: ['test/unit'],
    extensions: ['ts'],
    ignored: ['**/slow/**'],
  })
  assert.deepEqual(readMochaCommand(JSON.stringify(together)), {
    nodeArguments: ['--import=tsx'],
    program: PROGRAM,
    options: ['--ui=bdd'],
    files: ['test/unit'],
    extensions: ['ts'],
    ignored: ['**/slow/**'],
  })
})

test('an answer that holds no command of Mocha is no answer', () => {
  // Act / Assert
  assert.equal(readMochaCommand(''), undefined)
  assert.equal(readMochaCommand('{"a":1}'), undefined)
  assert.equal(readMochaCommand('["node","server.js"]'), undefined)
})

/** Whether the Mocha command with these words runs a file of the folder `/repo/app/[id]`, whose name looks like a pattern. */
function picks(words: string[], path: string): boolean {
  const command = readMochaCommand(JSON.stringify([PROGRAM, ...words]))
  assert.ok(command)
  return mochaCommandPicks(command, '/repo/app/[id]', `/repo/app/[id]/${path}`)
}

test('a Mocha command runs the files, folders and patterns it names, and "test" without any', () => {
  // Act / Assert
  assert.equal(picks([], 'test/a.test.js'), true)
  assert.equal(picks([], 'test/e2e/a.test.js'), false)
  assert.equal(picks(['--recursive'], 'test/e2e/a.test.js'), true)
  assert.equal(picks(['--recursive', '.'], 'test/e2e/a.test.js'), true)
  assert.equal(picks(['./test/e2e/'], 'test/e2e/a.test.js'), true)
  assert.equal(picks(['test/unit'], 'test/e2e/a.test.js'), false)
  assert.equal(picks(['test/**/*.test.js'], 'test/e2e/a.test.js'), true)
  assert.equal(picks(['lib/[id]/a.test.js'], 'lib/[id]/a.test.js'), true)
  assert.equal(
    picks(['--recursive', '--ignore', './test/e2e/**'], 'test/e2e/a.test.js'),
    false,
  )
})

test('a folder gives a Mocha command only the files with its extensions, and js, cjs and mjs without any', () => {
  // Act / Assert
  assert.equal(picks(['test'], 'test/a.js'), true)
  assert.equal(picks(['test'], 'test/a.cjs'), true)
  assert.equal(picks(['test'], 'test/a.mjs'), true)
  assert.equal(picks(['test'], 'test/a.ts'), false)
  assert.equal(picks(['test', '--extension', 'ts'], 'test/a.ts'), true)
  assert.equal(picks(['test', '--extension', 'ts'], 'test/a.js'), false)
  assert.equal(picks(['test', '--extension=.spec.ts'], 'test/a.spec.ts'), true)
  assert.equal(picks(['test', '--extension=.spec.ts'], 'test/a.ts'), false)
  assert.equal(picks(['--recursive', 'test'], 'test/e2e/a.ts'), false)
  assert.equal(
    picks(['--recursive', 'test', '--extension=ts'], 'test/e2e/a.ts'),
    true,
  )
  // A file or a pattern says the ending itself, or leaves it out.
  assert.equal(picks(['test/a.ts'], 'test/a.ts'), true)
  assert.equal(picks(['test/*'], 'test/a.ts'), true)
  assert.equal(picks(['test/a'], 'test/a.js'), true)
  assert.equal(picks(['test/a'], 'test/a.ts'), false)
})

test('a Mocha command that names files, folders and exceptions from the root of the disk is read as one that names them from its folder', () => {
  // Arrange
  const folder = '/repo/app/[id]'

  // Act / Assert
  assert.equal(picks([`${folder}/test/*.js`], 'test/a.js'), true)
  assert.equal(picks([`${folder}/test/*.js`], 'test/e2e/a.js'), false)
  assert.equal(picks([`${folder}/test/e2e/`], 'test/e2e/a.js'), true)
  assert.equal(picks([`${folder}/test/a.js`], 'test/a.js'), true)
  assert.equal(picks(['/repo/other/test/*.js'], 'test/a.js'), false)
  assert.equal(
    picks(
      [`${folder}/test/**/*.js`, '--ignore', `${folder}/test/e2e/**`],
      'test/e2e/a.js',
    ),
    false,
  )
})
