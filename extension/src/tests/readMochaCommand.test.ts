import assert from 'node:assert/strict'
import { mkdir, mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { mochaCommandPicks, readMochaCommand } from '../utils/readMochaCommand'

import { removeTestFolder } from './utils/removeTestFolder'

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
async function picks(words: string[], path: string): Promise<boolean> {
  const command = readMochaCommand(JSON.stringify([PROGRAM, ...words]))
  assert.ok(command)
  return mochaCommandPicks(command, '/repo/app/[id]', `/repo/app/[id]/${path}`)
}

test('a Mocha command runs the files, folders and patterns it names, and "test" without any', async () => {
  // Act / Assert
  assert.equal(await picks([], 'test/a.test.js'), true)
  assert.equal(await picks([], 'test/e2e/a.test.js'), false)
  assert.equal(await picks(['--recursive'], 'test/e2e/a.test.js'), true)
  assert.equal(await picks(['--recursive', '.'], 'test/e2e/a.test.js'), true)
  assert.equal(await picks(['./test/e2e/'], 'test/e2e/a.test.js'), true)
  assert.equal(await picks(['test/unit'], 'test/e2e/a.test.js'), false)
  assert.equal(await picks(['test/**/*.test.js'], 'test/e2e/a.test.js'), true)
  assert.equal(await picks(['lib/[id]/a.test.js'], 'lib/[id]/a.test.js'), true)
  assert.equal(
    await picks(
      ['--recursive', '--ignore', './test/e2e/**'],
      'test/e2e/a.test.js',
    ),
    false,
  )
})

test('a folder gives a Mocha command only the files with its extensions, and js, cjs and mjs without any', async () => {
  // Act / Assert
  assert.equal(await picks(['test'], 'test/a.js'), true)
  assert.equal(await picks(['test'], 'test/a.cjs'), true)
  assert.equal(await picks(['test'], 'test/a.mjs'), true)
  assert.equal(await picks(['test'], 'test/a.ts'), false)
  assert.equal(await picks(['test', '--extension', 'ts'], 'test/a.ts'), true)
  assert.equal(await picks(['test', '--extension', 'ts'], 'test/a.js'), false)
  assert.equal(
    await picks(['test', '--extension=.spec.ts'], 'test/a.spec.ts'),
    true,
  )
  assert.equal(
    await picks(['test', '--extension=.spec.ts'], 'test/a.ts'),
    false,
  )
  assert.equal(await picks(['--recursive', 'test'], 'test/e2e/a.ts'), false)
  assert.equal(
    await picks(['--recursive', 'test', '--extension=ts'], 'test/e2e/a.ts'),
    true,
  )
  // A file or a pattern says the ending itself, or leaves it out.
  assert.equal(await picks(['test/a.ts'], 'test/a.ts'), true)
  assert.equal(await picks(['test/*'], 'test/a.ts'), true)
  assert.equal(await picks(['test/a'], 'test/a.js'), true)
  assert.equal(await picks(['test/a'], 'test/a.ts'), false)
})

test('a Mocha command that names files, folders and exceptions from the root of the disk is read as one that names them from its folder', async () => {
  // Arrange
  const folder = '/repo/app/[id]'

  // Act / Assert
  assert.equal(await picks([`${folder}/test/*.js`], 'test/a.js'), true)
  assert.equal(await picks([`${folder}/test/*.js`], 'test/e2e/a.js'), false)
  assert.equal(await picks([`${folder}/test/e2e/`], 'test/e2e/a.js'), true)
  assert.equal(await picks([`${folder}/test/a.js`], 'test/a.js'), true)
  assert.equal(await picks(['/repo/other/test/*.js'], 'test/a.js'), false)
  assert.equal(
    await picks(
      [`${folder}/test/**/*.js`, '--ignore', `${folder}/test/e2e/**`],
      'test/e2e/a.js',
    ),
    false,
  )
})

// Protects: Mocha reads the folder it is given, so the script that names the file beside it is the one whose options count.
test('a Mocha command that names a folder does not run the file of the same name beside it', async (context) => {
  // Arrange
  const folder = await mkdtemp(join(tmpdir(), 'codebook-mocha-names-'))
  context.after(() => removeTestFolder(folder))
  await mkdir(join(folder, 'test/api'), { recursive: true })
  const command = readMochaCommand(JSON.stringify([PROGRAM, 'test/api']))
  assert.ok(command)

  // Act
  const besideTheFolder = await mochaCommandPicks(
    command,
    folder,
    join(folder, 'test/api.js'),
  )
  const insideTheFolder = await mochaCommandPicks(
    command,
    folder,
    join(folder, 'test/api/a.js'),
  )

  // Assert
  assert.equal(besideTheFolder, false)
  assert.equal(insideTheFolder, true)
})
