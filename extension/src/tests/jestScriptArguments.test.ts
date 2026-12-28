import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  jestCommandPicks,
  type JestPick,
  jestScriptArguments,
} from '../utils/jestScriptArguments'

const NOTHING_DECLARED = { config: false, project: false }

test('Jest keeps how the script loads a file, and loses which tests it picks, coverage and watching', () => {
  // Arrange
  const script = [
    'src',
    '--coverage',
    '--watch',
    '-t',
    'adds',
    '--setupFiles',
    './a.js',
    './b.js',
    '--injectGlobals',
    'test',
    '--no-cache',
    '--reporters',
    'default',
    'jest-junit',
  ]

  // Act
  const kept = jestScriptArguments(script, NOTHING_DECLARED)

  // Assert
  assert.deepEqual(kept, [
    '--setupFiles=./a.js',
    '--setupFiles=./b.js',
    '--injectGlobals',
    '--no-cache',
  ])
})

test('a word that names tests behind an option with one value is no second value of it', () => {
  // Arrange
  const keptOf = (...words: string[]) =>
    jestScriptArguments(words, NOTHING_DECLARED)

  // Act / Assert
  assert.deepEqual(keptOf('--config', 'config/jest.unit.js', 'test/unit'), [
    '--config=config/jest.unit.js',
  ])
  assert.deepEqual(keptOf('-c', 'jest.unit.js', 'test/unit', 'test/api'), [
    '--config=jest.unit.js',
  ])
  assert.deepEqual(keptOf('--env', 'node', 'test/unit'), ['--env=node'])
  assert.deepEqual(keptOf('--rootDir', '.', 'test/unit'), ['--rootDir=.'])
  assert.deepEqual(keptOf('--cache', 'false', 'test/unit'), ['--cache=false'])
})

test('an option that the run replaces goes in every spelling Jest takes', () => {
  // Arrange
  const script = [
    '--max-workers',
    '2',
    '--maxWorkers=2',
    '-w2',
    '-w',
    '50%',
    '-it',
    'adds',
    '--no-coverage',
    '--coverageThreshold.global.lines=80',
    '--test-path-pattern=unit',
    '--test-environment-options.url=http://a',
  ]

  // Act
  const kept = jestScriptArguments(script, NOTHING_DECLARED)

  // Assert
  assert.deepEqual(kept, ['--test-environment-options.url=http://a'])
})

test("a declared configuration takes the place of a script's own one and of the options by which it chooses files", () => {
  // Arrange
  const script = [
    '--config',
    'jest.unit.js',
    '--testPathIgnorePatterns',
    'e2e',
    'slow',
    '--roots',
    'src',
    '--selectProjects',
    'web',
    '--env=node',
  ]

  // Act
  const besideConfig = jestScriptArguments(script, {
    config: true,
    project: false,
  })
  const besideProject = jestScriptArguments(script, {
    config: false,
    project: true,
  })

  // Assert
  assert.deepEqual(besideConfig, ['--env=node'])
  assert.deepEqual(besideProject, [
    '--config=jest.unit.js',
    '--testPathIgnorePatterns=e2e',
    '--testPathIgnorePatterns=slow',
    '--roots=src',
    '--env=node',
  ])
})

/** Whether a Jest command with these words, those behind `--` apart, runs a file of the folder `/repo`. */
function picks(
  path: string,
  runnerArguments: string[],
  trailingFiles: string[] = [],
): JestPick {
  const command = { runnerArguments, trailingFiles }
  return jestCommandPicks(command, '/repo', `/repo/${path}`)
}

test('the words by which a Jest script picks test files tell whether it was written for the cited one', () => {
  // Arrange
  const cited = 'test/e2e/login.test.js'

  // Act / Assert
  assert.equal(picks(cited, ['--runInBand', 'E2E']), 'yes')
  assert.equal(picks(cited, ['--runInBand', './test/unit']), 'no')
  assert.equal(picks(cited, ['--testPathPatterns', 'unit', 'e2e']), 'yes')
  assert.equal(picks(cited, ['--testPathPattern=unit']), 'no')
  assert.equal(picks(cited, ['--config', 'unit.js']), 'yes')
})

test('the words behind a double dash pick test files for Jest, whatever they begin with', () => {
  // Act / Assert
  assert.equal(picks('test/e2e/a.test.js', ['--ci'], ['unit']), 'no')
  assert.equal(picks('test/e2e/a.test.js', ['--ci'], ['e2e']), 'yes')
  assert.equal(picks('test/-odd.test.js', ['unit'], ['-odd']), 'yes')
})

test('a Jest script picks a file from the root of the disk, from the beginning of its folder and by its path', () => {
  // Act / Assert
  assert.equal(picks('test/a.test.js', ['/repo/test']), 'yes')
  assert.equal(picks('test/a.test.js', ['/repo/lib']), 'no')
  assert.equal(picks('test/a.test.js', ['^test/']), 'yes')
  assert.equal(picks('test/a.test.js', ['./test/']), 'yes')
  assert.equal(picks('lib/test/a.test.js', ['^test/']), 'perhaps')
  assert.equal(picks('lib/test/a.test.js', ['^unit/']), 'no')
  assert.equal(
    picks('app/[id]/a.test.js', ['--runTestsByPath', 'app/[id]/a.test.js']),
    'yes',
  )
})

// Protects: the script that names a file from the project's rootDir is asked before one for every test, whose environment is another one.
test('a Jest script picks a file from the rootDir that it names', () => {
  // Arrange
  const cited = 'src/unit/a.test.js'

  // Act / Assert
  assert.equal(picks(cited, ['--rootDir', 'src', './unit/']), 'yes')
  assert.equal(picks(cited, ['--rootDir=src', '^unit/']), 'yes')
  assert.equal(picks(cited, ['--rootDir', 'lib', './unit/']), 'no')
  // Only a configuration can say here that the root is src.
  assert.equal(picks(cited, ['--config', 'jest.json', './unit/']), 'perhaps')
})

// Protects: brackets are a set of letters in a pattern of Jest, and letters of the path only behind --runTestsByPath.
test('a pattern of a Jest script that looks like the path of a file is still a pattern', () => {
  // Arrange
  const cited = 'app/[id]/a.test.js'

  // Act / Assert
  assert.equal(picks(cited, ['--testPathPatterns=app/[id]/a.test.js']), 'no')
  assert.equal(picks(cited, ['app/[id]/a.test.js']), 'no')
  assert.equal(picks(cited, ['--runTestsByPath', 'app/']), 'no')
})
