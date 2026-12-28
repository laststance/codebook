import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'

import { preparePackageTestLaunch } from '../utils/preparePackageTestLaunch'

import {
  packageTestRepository,
  planTest,
  runTest,
  STAND_INS,
  WHERE,
} from './utils/packageTestRunnerHarness'

test('a stop in the cited Jest test belongs to it across awaits, timers and callbacks, and one in a hook or while the file loads does not', async (context) => {
  // Arrange
  const root = await packageTestRepository(context, 'jest', {
    'package.json': '{"scripts":{"test":"jest"}}',
    'test/basket.test.js': `${WHERE}
where('load')
describe('basket', () => {
  beforeAll(() => { where('before all') })
  beforeEach(() => { where('before each') })
  test('adds', async () => {
    where('body')
    await new Promise((resolve) => setTimeout(() => { where('timer'); resolve() }, 5))
    where('after await')
    if (total([1, 2]) !== 3) throw new Error('no')
  })
  test('is left out', () => { throw new Error('must not run') })
})
`,
  })

  // Act
  const { output, exitCode, verdict } = await runTest(context, root, 'jest', [
    'basket',
    'adds',
  ])

  // Assert
  assert.match(output, /^load: outside$/m)
  assert.match(output, /^before each: beforeEach > basket$/m)
  assert.match(output, /^body: test > basket > adds$/m)
  assert.match(output, /^timer: test > basket > adds$/m)
  assert.match(output, /^after await: test > basket > adds$/m)
  assert.doesNotMatch(output, /must not run/)
  assert.equal(exitCode, 0)
  assert.equal(verdict, 'passed')
})

test('a Jest test with a done callback or written as a generator is followed too', async (context) => {
  // Arrange
  const root = await packageTestRepository(context, 'jest', {
    'package.json': '{"jest":{}}',
    'test/basket.test.js': `${WHERE}
test('with done', (done) => { setImmediate(() => { where('callback'); done() }) })
test('by steps', function* () { const prices = yield Promise.resolve([4]); where('step'); total(prices) })
`,
  })

  // Act
  const withCallback = await runTest(context, root, 'jest', ['with done'])
  const generator = await runTest(context, root, 'jest', ['by steps'])

  // Assert
  assert.match(withCallback.output, /^callback: test > with done$/m)
  assert.equal(withCallback.verdict, 'passed')
  assert.match(generator.output, /^step: test > by steps$/m)
  assert.equal(generator.verdict, 'passed')
})

test("a pause never ends a Jest test: the file's and the test's own timeouts are off for the cited test", async (context) => {
  // Arrange
  const root = await packageTestRepository(context, 'jest', {
    'package.json': '{"jest":{}}',
    'test/basket.test.js': `jest.setTimeout(300)
test('own', () => {}, 200)
test('of the file', () => {})
`,
  })

  // Act
  const own = await runTest(context, root, 'jest', ['own'])
  const ofTheFile = await runTest(context, root, 'jest', ['of the file'])

  // Assert
  assert.match(own.output, /✓ own timeout 600000/)
  assert.match(ofTheFile.output, /✓ of the file timeout 600000/)
})

test('a failing, skipped, repeated or unknown Jest test never reads as passed', async (context) => {
  // Arrange
  const root = await packageTestRepository(context, 'jest', {
    'package.json': '{"jest":{}}',
    'test/basket.test.js': `jest.retryTimes(1)
let runs = 0
test('fails', () => { throw new Error('expected 5, received 4') })
test('works the second time', () => { runs += 1; if (runs === 1) throw new Error('first') })
test.skip('later', () => {})
test('twin', () => {})
test('twin', () => {})
`,
  })
  const verdictOf = async (title: string) =>
    (await runTest(context, root, 'jest', [title])).verdict

  // Act
  const failed = await runTest(context, root, 'jest', ['fails'])

  // Assert
  assert.equal(failed.verdict, 'failed')
  assert.equal(failed.exitCode, 1)
  assert.match(failed.output, /expected 5, received 4/)
  assert.match(
    await verdictOf('works the second time'),
    /passed only after Jest ran it again/,
  )
  assert.match(await verdictOf('later'), /Jest skipped the cited test/)
  assert.match(await verdictOf('twin'), /matched 2 tests/)
  assert.match(await verdictOf('nothing'), /matched no test/)
})

test("a Jest run takes the script's options and variables, one file and one process, and measures no coverage", async (context) => {
  // Arrange
  const root = await packageTestRepository(context, 'jest', {
    'package.json': '{"private":true}',
    'packages/shop/package.json':
      '{"scripts":{"test":"TZ=UTC NODE_OPTIONS=\\"$NODE_OPTIONS --conditions=dev\\" dotenv -e .env.test -- jest --coverage --env node test/unit"}}',
    'packages/shop/test/basket.test.js': "test('adds', () => {})\n",
  })

  // Act
  const { plan, output, verdict } = await runTest(
    context,
    root,
    'jest',
    ['adds'],
    { testFile: 'packages/shop/test/basket.test.js' },
  )

  // Assert
  assert.deepEqual(plan.summary, {
    runner: 'jest',
    runnerVersion: '30.1.0',
    workingFolder: 'packages/shop',
    script: 'test',
    scriptWordsLeftOut: ['dotenv -e .env.test', '$NODE_OPTIONS'],
  })
  assert.deepEqual(plan.nodeArguments, ['--conditions=dev'])
  assert.deepEqual(plan.environment, { TZ: 'UTC' })
  const given = /^jest runs with (.*)$/m.exec(output)?.[1] ?? ''
  assert.match(given, /"--env=node"/)
  assert.match(given, /"--runInBand"/)
  assert.match(given, /"--runTestsByPath"/)
  assert.match(given, /"--coverage=false"/)
  assert.doesNotMatch(given, /"--coverage"/)
  assert.equal(verdict, 'passed')
})

test('a file of several Jest projects is refused with their names, and runs in the declared one', async (context) => {
  // Arrange
  const root = await packageTestRepository(context, 'jest', {
    'package.json': '{"scripts":{"test":"jest --config=jest.config.json"}}',
    'jest.config.json': JSON.stringify({
      prints: '[env] 2 variables set\n{ no JSON }\n["neither"]',
      projects: [
        { name: 'node', files: ['test/basket.test.js'] },
        { name: 'browser (dom)', files: ['test/basket.test.js'] },
        { name: 'types', files: ['test/types.test.js'] },
      ],
    }),
    'test/basket.test.js': "test('adds', () => {})\n",
  })

  // Act
  const declared = await planTest(root, 'jest', ['adds'], {
    project: 'browser (dom)',
  })

  // Assert
  assert.equal(declared.plan.summary.project, 'browser (dom)')
  assert.ok(declared.plan.command.includes('--selectProjects=browser (dom)'))
  await assert.rejects(planTest(root, 'jest', ['adds']), {
    code: 'INVALID_CONFIGURATION',
    message:
      'node-test preparation refused: test/basket.test.js belongs to several Jest projects, so it would run once in each: "node", "browser (dom)". Declare one of them as project.',
  })
  await assert.rejects(planTest(root, 'jest', ['adds'], { project: 'web' }), {
    code: 'INVALID_CONFIGURATION',
    message:
      'node-test preparation refused: Jest has no project named "web". Its projects are: "node", "browser (dom)", "types".',
  })
})

test('a file that Jest projects without a name run is refused before the start with the way to choose one, and runs where only one of them takes it', async (context) => {
  // Arrange
  const repositoryWith = (projects: object[]) =>
    packageTestRepository(context, 'jest', {
      'package.json': '{"scripts":{"test":"jest"}}',
      'jest.config.json': JSON.stringify({ projects }),
      'test/basket.test.js': "test('adds', () => {})\n",
    })
  const files = ['test/basket.test.js']
  const others = ['test/types.test.js']

  // Act
  const alone = await runTest(
    context,
    await repositoryWith([{ name: 'types', files: others }, { files }]),
    'jest',
    ['adds'],
  )

  // Assert
  assert.equal(alone.plan.summary.project, undefined)
  assert.equal(alone.verdict, 'passed')
  await assert.rejects(
    planTest(await repositoryWith([{ files }, { files }]), 'jest', ['adds']),
    {
      code: 'INVALID_CONFIGURATION',
      message:
        'node-test preparation refused: test/basket.test.js belongs to 2 Jest projects, so it would run once in each: 2 without a displayName. Declare the configuration file of one project alone as config.',
    },
  )
  await assert.rejects(
    planTest(
      await repositoryWith([{ name: 'node', files }, { files }]),
      'jest',
      ['adds'],
    ),
    {
      message:
        /: "node" and 1 without a displayName\. Declare one with a name as project, or/,
    },
  )
})

test('a Jest test runs with the options and variables of the script that runs its file', async (context) => {
  // Arrange
  const root = await packageTestRepository(context, 'jest', {
    'package.json': JSON.stringify({
      scripts: {
        test: 'jest --testPathIgnorePatterns test',
        'test:watch': 'jest --testPathIgnorePatterns test --watch',
        'test:other': 'STAGE=other jest other',
        'test:broken': 'jest --config broken.json test/basket',
        'test:e2e': 'STAGE=e2e jest --config e2e.json basket',
        'test:smoke': 'STAGE=smoke jest --config smoke.json smoke',
      },
    }),
    'broken.json': '{"fails":"Validation Error"}',
    'e2e.json': '{}',
    'smoke.json': '{}',
    'test/basket.test.js': "test('adds', () => {})\n",
  })

  // Act
  const found = await planTest(root, 'jest', ['adds'])
  const declared = await planTest(root, 'jest', ['adds'], {
    config: 'smoke.json',
  })

  // Assert
  assert.equal(found.plan.summary.script, 'test:e2e')
  assert.deepEqual(found.plan.environment, { STAGE: 'e2e' })
  assert.equal(declared.plan.summary.script, 'test:smoke')
  assert.deepEqual(declared.plan.environment, { STAGE: 'smoke' })
  assert.deepEqual(
    declared.plan.command.filter((word) => word.startsWith('--config')),
    ['--config=smoke.json'],
  )
})

test('a Jest test runs with the script that names its folder behind a double dash', async (context) => {
  // Arrange
  const root = await packageTestRepository(context, 'jest', {
    'package.json': JSON.stringify({
      scripts: {
        test: 'STAGE=unit jest -- test/unit',
        'test:basket': 'STAGE=basket jest -- test/basket',
      },
    }),
    'test/basket.test.js': "test('adds', () => {})\n",
  })

  // Act
  const { plan } = await planTest(root, 'jest', ['adds'])

  // Assert
  assert.equal(plan.summary.script, 'test:basket')
  assert.deepEqual(plan.environment, { STAGE: 'basket' })
})

test("where the package's scripts leave a file out, the refusal names a start that runs it", async (context) => {
  // Arrange
  const root = await packageTestRepository(context, 'jest', {
    'package.json':
      '{"scripts":{"test":"TZ=UTC jest --testPathIgnorePatterns test"}}',
    'other.json': '{"projects":[{"files":[]}]}',
    'test/basket.test.js': "test('adds', () => {})\n",
  })

  // Act
  const declared = await planTest(root, 'jest', ['adds'], {
    config: 'package.json',
  })

  // Assert
  assert.deepEqual(declared.plan.environment, { TZ: 'UTC' })
  assert.ok(
    declared.plan.command.includes(`--config=${join(root, 'package.json')}`),
  )
  await assert.rejects(planTest(root, 'jest', ['adds']), {
    code: 'INVALID_CONFIGURATION',
    message:
      /leaves the file out\. Declare the configuration file that takes it as config; .* can declare its package\.json\.$/,
  })
  await assert.rejects(
    planTest(root, 'jest', ['adds'], { config: 'other.json' }),
    {
      code: 'INVALID_CONFIGURATION',
      message: /leaves the file out\. Declare another configuration file/,
    },
  )
})

test('a file that Jest does not run, and a project that another test runner runs, are refused before anything starts', async (context) => {
  // Arrange
  const repositoryWith = (projects: object[]) =>
    packageTestRepository(context, 'jest', {
      'package.json': '{"scripts":{"test":"jest"}}',
      'jest.config.json': JSON.stringify({ projects }),
      'test/basket.test.js': "test('adds', () => {})\n",
    })
  const files = ['test/basket.test.js']

  // Act / Assert
  await assert.rejects(
    planTest(await repositoryWith([{ files: [] }]), 'jest', ['adds']),
    {
      code: 'INVALID_CONFIGURATION',
      message:
        /^node-test preparation refused: Jest does not run test\/basket\.test\.js: its testMatch/,
    },
  )
  await assert.rejects(
    planTest(
      await repositoryWith([{ files, testRunner: '/opt/jest-jasmine2/i.js' }]),
      'jest',
      ['adds'],
    ),
    { code: 'INVALID_CONFIGURATION', message: /follows only jest-circus/ },
  )
  await assert.rejects(
    planTest(
      await repositoryWith([{ files, runner: '/opt/jest-electron/i.js' }]),
      'jest',
      ['adds'],
    ),
    {
      code: 'INVALID_CONFIGURATION',
      message: /instead of Jest's own runner, and Codebook cannot follow/,
    },
  )
})

test("Jest's own words reach the chat when its configuration does not load", async (context) => {
  // Arrange
  const root = await packageTestRepository(context, 'jest', {
    'package.json': '{"jest":{}}',
    'jest.config.json':
      '{"fails":"Validation Error: preset not found","projects":[]}',
    'test/basket.test.js': "test('adds', () => {})\n",
  })

  // Act / Assert
  await assert.rejects(planTest(root, 'jest', ['adds']), (error: Error) => {
    assert.match(
      error.message,
      /^The node-test run was not started: Jest did not say how it runs test\/basket\.test\.js\./,
    )
    assert.match(
      'causeDetail' in error ? String(error.causeDetail) : '',
      /Validation Error: preset not found/,
    )
    return true
  })
})

test("react-scripts' own test file is started, because its command would start Jest in a second process", async (context) => {
  // Arrange
  const root = await packageTestRepository(context, 'jest', {
    'package.json': '{"scripts":{"test":"react-scripts test"}}',
    'node_modules/react-scripts/package.json':
      '{"name":"react-scripts","version":"5.0.1","bin":{"react-scripts":"./bin/react-scripts.js"}}',
    'node_modules/react-scripts/bin/react-scripts.js': 'process.exit(1)',
    'node_modules/react-scripts/scripts/test.js':
      STAND_INS.jest['node_modules/jest/bin/jest.js']!,
    'test/basket.test.js': "test('adds', () => {})\n",
  })

  // Act
  const { plan, verdict } = await runTest(context, root, 'jest', ['adds'])

  // Assert
  assert.equal(
    plan.command[0],
    join(root, 'node_modules/react-scripts/scripts/test.js'),
  )
  assert.equal(plan.summary.runnerVersion, '30.1.0')
  assert.equal(verdict, 'passed')
})

test('a configuration that changed between the consent and the start refuses the start', async (context) => {
  // Arrange
  const root = await packageTestRepository(context, 'jest', {
    'package.json': '{"scripts":{"test":"jest"}}',
    'jest.config.js': 'module.exports = {}\n',
    'test/basket.test.js': "test('adds', () => {})\n",
  })
  const { configuration, plan } = await planTest(root, 'jest', ['adds'])
  await writeFile(join(root, 'jest.config.js'), 'module.exports = { a: 1 }\n')

  // Act / Assert
  await assert.rejects(preparePackageTestLaunch(root, configuration, plan), {
    code: 'INVALID_CONFIGURATION',
    message: /jest\.config\.js changed/,
  })
})

test('a runner that is not installed is named with what to do', async (context) => {
  // Arrange
  const root = await packageTestRepository(context, undefined, {
    'package.json': '{"scripts":{"test":"jest"}}',
    'test/basket.test.js': "test('adds', () => {})\n",
  })

  // Act / Assert
  await assert.rejects(planTest(root, 'jest', ['adds']), {
    code: 'PREREQUISITE_MISSING',
    message:
      /node-test found no jest in a node_modules folder at or above the repository root\. Install/,
  })
})
