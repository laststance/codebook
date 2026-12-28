import assert from 'node:assert/strict'
import { test } from 'node:test'

import { readRunnerCommands } from '../utils/readRunnerCommands'

test("a script's variables, Node options and runner options reach the run, and its other commands do not", () => {
  // Arrange
  const scripts = {
    lint: 'eslint .',
    test: 'tsc -p . && cross-env TZ=UTC NAME="a b" node --conditions=dev ./node_modules/mocha/bin/mocha.js -r ts-node/register \'test/**/*.ts\' ; echo done',
  }

  // Act
  const commands = readRunnerCommands(scripts, 'mocha', {})

  // Assert
  assert.deepEqual(commands, [
    {
      script: 'test',
      program: 'mocha',
      environment: { TZ: 'UTC', NAME: 'a b' },
      nodeArguments: ['--conditions=dev'],
      runnerArguments: ['-r', 'ts-node/register', 'test/**/*.ts'],
      trailingFiles: [],
      leftOut: [],
    },
  ])
})

test('a variable in a script is replaced as a shell does it, and one without a value is named', () => {
  // Arrange
  const scripts = {
    test: 'NODE_OPTIONS="$NODE_OPTIONS --experimental-vm-modules" jest --config "${PWD}/jest.unit.js" $MORE --testPathPattern \'$NOT\' "a\\$b.test$"',
  }

  // Act
  const [command] = readRunnerCommands(scripts, 'jest', { PWD: '/repo' })

  // Assert
  assert.deepEqual(command, {
    script: 'test',
    program: 'jest',
    environment: { NODE_OPTIONS: ' --experimental-vm-modules' },
    nodeArguments: [],
    runnerArguments: [
      '--config',
      '/repo/jest.unit.js',
      '--testPathPattern',
      '$NOT',
      'a$b.test$',
    ],
    trailingFiles: [],
    leftOut: ['$NODE_OPTIONS', '$MORE'],
  })
})

test('words that only a shell can read are left out of the run and named', () => {
  // Arrange
  const scripts = {
    test: 'PORT=${PORT:-3000} jest $(git diff --name-only | head) --maxWorkers=`nproc --all` --env node',
  }

  // Act
  const [command] = readRunnerCommands(scripts, 'jest', { PORT: '1' })

  // Assert
  assert.deepEqual(command?.environment, {})
  assert.deepEqual(command?.runnerArguments, ['--env', 'node'])
  assert.deepEqual(command?.leftOut, [
    'PORT=${PORT:-3000}',
    '$(git diff --name-only | head)',
    '--maxWorkers=`nproc --all`',
  ])
})

test('a file of variables that a script loads for the runner is named, since the run does without it', () => {
  // Arrange
  const callOf = (test: string) => {
    const [command] = readRunnerCommands({ test }, 'jest', {})
    return [command?.leftOut, command?.environment, command?.runnerArguments]
  }

  // Act / Assert
  assert.deepEqual(callOf('dotenv -e .env.test -- jest --ci'), [
    ['dotenv -e .env.test'],
    {},
    ['--ci'],
  ])
  assert.deepEqual(callOf('env-cmd -f .env.test cross-env TZ=UTC jest'), [
    ['env-cmd -f .env.test'],
    { TZ: 'UTC' },
    [],
  ])
  assert.deepEqual(callOf('npx dotenvx run -- jest'), [['dotenvx run'], {}, []])
})

test('a script that starts another one of the same package gives its options and variables with its own', () => {
  // Arrange
  const callOf = (test: string) => {
    const scripts = {
      test,
      jest: 'tsc && API_URL=$HOST/api jest --config unit.js',
    }
    const [command] = readRunnerCommands(scripts, 'jest', {})
    return [command?.script, command?.environment, command?.runnerArguments]
  }

  // Act / Assert
  assert.deepEqual(callOf('HOST=http://a npm run jest --silent -- --ci'), [
    'test',
    { HOST: 'http://a', API_URL: 'http://a/api' },
    ['--config', 'unit.js', '--ci'],
  ])
  assert.deepEqual(callOf('yarn jest --ci'), [
    'test',
    { API_URL: '/api' },
    ['--config', 'unit.js', '--ci'],
  ])
  // These start the runner itself.
  assert.deepEqual(callOf('npx jest --ci'), ['test', {}, ['--ci']])
  assert.deepEqual(callOf('pnpm exec jest --ci'), ['test', {}, ['--ci']])
})

test('the test files that a script names behind a double dash are kept apart from its options', () => {
  // Arrange
  const callOf = (test: string) => {
    const scripts = { test, unit: 'mocha --ui tdd -- test/unit' }
    const [command] = readRunnerCommands(scripts, 'mocha', {})
    return [command?.runnerArguments, command?.trailingFiles]
  }

  // Act / Assert
  assert.deepEqual(callOf('dotenv -- mocha --bail -- "test/a b" -odd.js'), [
    ['--bail'],
    ['test/a b', '-odd.js'],
  ])
  // What the caller adds stands behind the script's own dash too.
  assert.deepEqual(callOf('yarn unit test/api'), [
    ['--ui', 'tdd'],
    ['test/unit', 'test/api'],
  ])
})

test('scripts that start each other in a circle end the search', () => {
  // Arrange
  const scripts = { test: 'npm run mocha', mocha: 'npm test' }

  // Act / Assert
  assert.deepEqual(readRunnerCommands(scripts, 'mocha', {}), [])
})

test('a script that another one starts twice counts with the options of each start', () => {
  // Arrange
  const scripts = {
    test: 'npm run suite -- --config unit.js && npm run suite -- --config browser.js',
    suite: 'mocha',
  }

  // Act
  const commands = readRunnerCommands(scripts, 'mocha', {})

  // Assert
  assert.deepEqual(
    commands.map(({ script, runnerArguments }) => [script, runnerArguments]),
    [
      ['test', ['--config', 'unit.js']],
      ['test', ['--config', 'browser.js']],
      ['suite', []],
    ],
  )
})

test('scripts that multiply without end are refused with the reason and do not keep the editor busy', () => {
  // Arrange
  const scripts = Object.fromEntries(
    Array.from({ length: 40 }, (_, step) => [
      `step${step}`,
      step === 39
        ? 'mocha'
        : `npm run step${step + 1} -- --a && npm run step${step + 1} -- --b`,
    ]),
  )

  // Act / Assert
  assert.throws(() => readRunnerCommands(scripts, 'mocha', {}), {
    code: 'INVALID_CONFIGURATION',
    message: /over 100,000 commands/,
  })
})

test("a coverage tool's file is no option of Node, and Node's options in front of it are the tool's", () => {
  // Arrange
  const nodeArgumentsOf = (test: string) =>
    readRunnerCommands({ test }, 'mocha', {})[0]?.nodeArguments

  // Act / Assert
  assert.deepEqual(
    nodeArgumentsOf(
      'node --expose-gc node_modules/nyc/bin/nyc.js --reporter=lcov mocha',
    ),
    [],
  )
  assert.deepEqual(
    nodeArgumentsOf('c8 node --expose-gc node_modules/.bin/mocha'),
    ['--expose-gc'],
  )
})

test('react-scripts test is found as the start of Jest', () => {
  // Arrange
  const scripts = {
    start: 'react-scripts start',
    test: 'react-scripts test --env=jsdom',
  }

  // Act
  const commands = readRunnerCommands(scripts, 'jest', {})

  // Assert
  assert.equal(commands.length, 1)
  assert.equal(commands[0]?.program, 'react-scripts')
  assert.deepEqual(commands[0]?.runnerArguments, ['--env=jsdom'])
})

test('every script that calls the runner is found, the script "test" first', () => {
  // Arrange
  const scripts = {
    'test:browser': 'mocha --config browser.json',
    test: 'nyc mocha --config unit.json',
  }

  // Act
  const commands = readRunnerCommands(scripts, 'mocha', {})

  // Assert
  assert.deepEqual(
    commands.map(({ script, runnerArguments }) => [script, runnerArguments]),
    [
      ['test', ['--config', 'unit.json']],
      ['test:browser', ['--config', 'browser.json']],
    ],
  )
})

test('a script that only names the runner is not read as its call', () => {
  // Arrange
  const scripts = {
    lint: 'eslint jest mocha',
    setup: 'npm install mocha',
    unit: 'vitest run',
    native: 'bun test jest mocha',
  }

  // Act / Assert
  assert.deepEqual(readRunnerCommands(scripts, 'mocha', {}), [])
  assert.deepEqual(readRunnerCommands(scripts, 'jest', {}), [])
})
