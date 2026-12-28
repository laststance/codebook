import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  packageTestRepository,
  planTest,
  runTest,
  WHERE,
} from './utils/packageTestRunnerHarness'
import { removeTestFolder } from './utils/removeTestFolder'

test('a stop in the cited Mocha test belongs to it across awaits and callbacks, and one in a hook or while the file loads does not', async (context) => {
  // Arrange
  const root = await packageTestRepository(context, 'mocha', {
    'package.json': '{"scripts":{"test":"mocha"}}',
    'test/basket.test.js': `${WHERE}
where('load')
describe('basket', () => {
  beforeEach(() => { where('before each') })
  it('adds', async () => {
    where('body')
    await new Promise((resolve) => setTimeout(resolve, 5))
    where('after await')
    if (total([1, 2]) !== 3) throw new Error('no')
  })
  it('with done', (done) => { setImmediate(() => { where('callback'); done() }) })
})
`,
  })

  // Act
  const awaiting = await runTest(context, root, 'mocha', ['basket', 'adds'])
  const withCallback = await runTest(context, root, 'mocha', [
    'basket',
    'with done',
  ])

  // Assert
  assert.match(awaiting.output, /^load: outside$/m)
  assert.match(awaiting.output, /^before each: beforeEach > basket$/m)
  assert.match(awaiting.output, /^body: test > basket > adds$/m)
  assert.match(awaiting.output, /^after await: test > basket > adds$/m)
  assert.match(awaiting.output, /^✓ adds$/m)
  assert.doesNotMatch(awaiting.output, /callback/)
  assert.equal(awaiting.verdict, 'passed')
  assert.match(withCallback.output, /^callback: test > basket > with done$/m)
  assert.equal(withCallback.verdict, 'passed')
})

test('a pause never ends a Mocha test: the timeouts of its suite, its options and its body are off', async (context) => {
  // Arrange
  const root = await packageTestRepository(context, 'mocha', {
    'package.json': '{"mocha":{}}',
    'test/basket.test.js': `describe('slow', function () {
  this.timeout(100)
  it('of the suite', () => {})
  it('of the body', function () { this.timeout(50) })
})
`,
  })

  // Act
  const ofTheSuite = await runTest(context, root, 'mocha', [
    'slow',
    'of the suite',
  ])
  const ofTheBody = await runTest(context, root, 'mocha', [
    'slow',
    'of the body',
  ])

  // Assert
  assert.match(ofTheSuite.output, /^timeout 0$/m)
  assert.match(ofTheBody.output, /^timeout 0$/m)
})

test('a failing, skipped or unknown Mocha test never reads as passed', async (context) => {
  // Arrange
  const root = await packageTestRepository(context, 'mocha', {
    'package.json': '{"mocha":{}}',
    'test/basket.test.js': `it('fails', () => { throw new Error('expected 5, received 4') })
it.skip('later', () => {})
`,
  })

  // Act
  const failed = await runTest(context, root, 'mocha', ['fails'])
  const skipped = await runTest(context, root, 'mocha', ['later'])
  const unknown = await runTest(context, root, 'mocha', ['nothing'])

  // Assert
  assert.equal(failed.verdict, 'failed')
  assert.equal(failed.exitCode, 1)
  assert.match(failed.output, /expected 5, received 4/)
  assert.match(skipped.verdict, /Mocha skipped the cited test/)
  assert.match(unknown.verdict, /matched no test/)
})

test("a Mocha run starts Node with the configuration's and the script's options in one process, and leaves the other test files out", async (context) => {
  // Arrange
  const root = await packageTestRepository(context, 'mocha', {
    'package.json': '{"private":true}',
    'packages/shop/package.json':
      '{"scripts":{"test":"TZ=UTC mocha --require ./setup.js \\"test/**/*.js\\""}}',
    'packages/shop/.mocharc.json': '{"node-option":["conditions=dev"]}',
    'packages/shop/test/basket.test.js': "it('adds', () => {})\n",
  })

  // Act
  const { plan, launch, verdict } = await runTest(
    context,
    root,
    'mocha',
    ['adds'],
    { testFile: 'packages/shop/test/basket.test.js' },
  )

  // Assert
  assert.deepEqual(plan.summary, {
    runner: 'mocha',
    runnerVersion: '11.2.0',
    workingFolder: 'packages/shop',
    script: 'test',
  })
  assert.deepEqual(plan.nodeArguments, ['--conditions=dev'])
  assert.equal(launch.environment.TZ, 'UTC')
  assert.match(plan.command[0]!, /node_modules\/mocha\/lib\/cli\/cli\.js$/)
  assert.ok(plan.command.includes('--parallel=false'))
  assert.ok(plan.command.includes('--grep=^adds$'))
  // The cited file stands in the place of the script's pattern.
  assert.deepEqual(
    plan.command.slice(1).filter((word) => !word.startsWith('-')),
    [plan.testFile],
  )
  assert.equal(verdict, 'passed')
})

test('a declared configuration and folder take the place of those Codebook finds', async (context) => {
  // Arrange
  const root = await packageTestRepository(context, 'mocha', {
    'package.json': '{"scripts":{"test":"mocha"}}',
    'config/integration.json': '{"node-option":["conditions=integration"]}',
    'packages/shop/package.json': '{"scripts":{"test":"mocha"}}',
    'packages/shop/test/basket.test.js': "it('adds', () => {})\n",
  })

  // Act
  const { plan } = await planTest(root, 'mocha', ['adds'], {
    testFile: 'packages/shop/test/basket.test.js',
    config: 'config/integration.json',
    packageRoot: '.',
    nodeOptions: { flags: ['--experimental-vm-modules'] },
  })

  // Assert
  assert.equal(plan.summary.workingFolder, '.')
  assert.deepEqual(plan.nodeArguments, [
    '--experimental-vm-modules',
    '--conditions=integration',
  ])
  assert.deepEqual(plan.summary.nodeOptions, ['--experimental-vm-modules'])
})

test('a Mocha test runs with the options and variables of the script that runs its file, or of the first one', async (context) => {
  // Arrange
  const root = await packageTestRepository(context, 'mocha', {
    'package.json': JSON.stringify({
      scripts: {
        test: 'STAGE=unit mocha test/unit',
        'test:broken': 'mocha --require missing --config broken.json',
        'test:e2e': 'STAGE=e2e mocha --config e2e.json',
      },
    }),
    'broken.json': 'no JSON',
    'e2e.json': '{"spec":["test/e2e/*.js"]}',
    'test/e2e/basket.test.js': "it('adds', () => {})\n",
    'lib/basket.test.js': "it('adds', () => {})\n",
  })

  // Act
  const chosen = await runTest(context, root, 'mocha', ['adds'], {
    testFile: 'test/e2e/basket.test.js',
  })
  const declared = await planTest(root, 'mocha', ['adds'], {
    testFile: 'test/e2e/basket.test.js',
    config: 'e2e.json',
  })
  const ofNoScript = await planTest(root, 'mocha', ['adds'], {
    testFile: 'lib/basket.test.js',
  })

  // Assert
  assert.equal(chosen.plan.summary.script, 'test:e2e')
  assert.deepEqual(chosen.plan.environment, { STAGE: 'e2e' })
  assert.equal(chosen.verdict, 'passed')
  assert.deepEqual(declared.plan.environment, { STAGE: 'e2e' })
  assert.equal(ofNoScript.plan.summary.script, 'test')
})

test('a --fgrep of the script or the configuration does not end the run of the cited Mocha test', async (context) => {
  // Arrange
  const root = await packageTestRepository(context, 'mocha', {
    'package.json': '{"scripts":{"test":"mocha --fgrep=other"}}',
    '.mocharc.json': '{"fgrep":"another"}',
    'test/basket.test.js': "it('adds', () => {})\n",
  })

  // Act
  const { verdict } = await runTest(context, root, 'mocha', ['adds'])

  // Assert
  assert.equal(verdict, 'passed')
})

test('a Mocha test runs with the script that names its folder behind a double dash', async (context) => {
  // Arrange
  const root = await packageTestRepository(context, 'mocha', {
    'package.json': JSON.stringify({
      scripts: {
        test: 'STAGE=unit mocha -- test/unit',
        'test:integration': 'STAGE=integration mocha -- test/integration',
      },
    }),
    'test/integration/basket.test.js': `it('adds', () => { if (process.env.STAGE !== 'integration') throw new Error('no') })\n`,
  })

  // Act
  const { plan, verdict } = await runTest(context, root, 'mocha', ['adds'], {
    testFile: 'test/integration/basket.test.js',
  })

  // Assert
  assert.equal(plan.summary.script, 'test:integration')
  assert.deepEqual(plan.environment, { STAGE: 'integration' })
  assert.equal(verdict, 'passed')
})

test('a TypeScript test of Mocha keeps the loader of the script that takes its extension from the folder', async (context) => {
  // Arrange
  const root = await packageTestRepository(context, 'mocha', {
    'package.json': JSON.stringify({
      scripts: {
        test: 'mocha --extension js test',
        'test:ts': 'mocha --extension ts --require ./loader.js test',
      },
    }),
    'test/basket.test.ts': "it('adds', () => {})\n",
  })

  // Act
  const { plan } = await planTest(root, 'mocha', ['adds'], {
    testFile: 'test/basket.test.ts',
  })

  // Assert
  assert.equal(plan.summary.script, 'test:ts')
  assert.ok(plan.command.includes('--require=./loader.js'))
})

test('a Mocha test runs with the script that names its files from the root of the disk', async (context) => {
  // Arrange
  const root = await packageTestRepository(context, 'mocha', {
    'package.json': JSON.stringify({
      scripts: {
        test: 'mocha "$PWD/test/unit/*.js"',
        'test:all':
          'mocha "$PWD/test/**/*.js" --ignore "$PWD/test/integration/**"',
        'test:integration': 'STAGE=integration mocha "$PWD/test/integration"',
      },
    }),
    'test/integration/basket.test.js': "it('adds', () => {})\n",
  })

  // Act
  const { plan } = await planTest(root, 'mocha', ['adds'], {
    testFile: 'test/integration/basket.test.js',
  })

  // Assert
  assert.equal(plan.summary.script, 'test:integration')
  assert.deepEqual(plan.environment, { STAGE: 'integration' })
})

test('no other script starts beside a Mocha that failed and could not be ended', async (context) => {
  // Arrange
  const root = await packageTestRepository(context, 'mocha', {
    'package.json': JSON.stringify({
      scripts: { test: 'mocha --config broken.json', 'test:good': 'mocha' },
    }),
    'broken.json': 'no JSON',
    'test/basket.test.js': "it('adds', () => {})\n",
  })
  const kill = process.kill.bind(process)
  let firstGroup: number | undefined
  // Outside macOS, EPERM for a group means a live member of another user.
  context.mock.property(process, 'platform', 'linux')
  context.mock.method(
    process,
    'kill',
    (pid: number, signal?: string | number): true => {
      if (pid < 0) firstGroup ??= pid
      if (pid !== firstGroup) return kill(pid, signal)
      throw Object.assign(new Error('kill EPERM'), { code: 'EPERM' })
    },
  )
  const left: string[] = []

  // Act
  const outcome: unknown = await planTest(
    root,
    'mocha',
    ['adds'],
    {},
    ({ directory }) => left.push(directory),
  ).catch((error: unknown) => error)
  context.after(() => Promise.all(left.map(removeTestFolder)))

  // Assert
  assert.equal(left.length, 1)
  assert.ok(outcome instanceof Error, 'the second script was started')
  assert.match(outcome.message, /^The node-test run was not started: Mocha /)
  const cause = 'causeDetail' in outcome ? String(outcome.causeDetail) : ''
  assert.match(
    cause,
    /a process of that group may still run\. No further script/,
  )
  assert.ok(cause.includes(`the folder ${left[0]} is kept`))
  // Mocha's own error is still there.
  assert.match(cause, /is not valid JSON/)
})
