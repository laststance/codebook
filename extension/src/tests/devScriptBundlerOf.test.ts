import assert from 'node:assert/strict'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'

import { devScriptBundlerOf } from '../utils/devScriptBundlerOf'
import { startsNextWithTurbopack } from '../utils/nextVersionSupport'
import { readNextDevScript } from '../utils/readNextDevPreparation'

import { removeTestFolder } from './utils/removeTestFolder'

/**
 * Reads the bundler of a project from its `package.json`, as a run does before anything starts.
 * @param scripts - The project's scripts.
 * @param version - The installed Next.
 */
async function bundlerOf(
  context: TestContext,
  scripts: Record<string, string | undefined>,
  version: string | undefined,
) {
  const root = await mkdtemp(join(tmpdir(), 'codebook-dev-bundler-'))
  context.after(() => removeTestFolder(root))
  await writeFile(join(root, 'package.json'), JSON.stringify({ scripts }))
  return devScriptBundlerOf(await readNextDevScript(root, 'darwin'), version)
}

for (const {
  dev,
  scripts = {},
  version,
  bundler,
  option,
  reason,
  isAssumed = false,
} of [
  {
    dev: 'next dev --turbopack -p 4100',
    version: '16.5.3',
    bundler: 'turbopack',
    option: '--turbopack',
    reason: 'The dev script runs `next dev --turbopack`.',
  },
  {
    dev: 'next dev --turbo',
    version: '15.5.31',
    bundler: 'turbopack',
    option: '--turbo',
    reason: 'The dev script runs `next dev --turbo`.',
  },
  {
    dev: 'next dev --webpack',
    version: '16.5.3',
    bundler: 'webpack',
    option: '--webpack',
    reason: 'The dev script runs `next dev --webpack`.',
  },
  {
    dev: 'next dev --webpack -p 3000',
    version: '16.5.3',
    bundler: 'webpack',
    option: '--webpack',
    reason: 'The dev script runs `next dev --webpack`.',
  },
  {
    dev: 'concurrently "next dev --webpack" "tsc -w"',
    version: '16.5.3',
    bundler: 'webpack',
    option: '--webpack',
    reason: 'The dev script runs `next dev --webpack`.',
  },
  {
    dev: 'next dev --webpack; echo ready',
    version: '16.5.3',
    bundler: 'webpack',
    option: '--webpack',
    reason: 'The dev script runs `next dev --webpack`.',
  },
  {
    dev: 'next dev --custom-webpack',
    version: '16.5.3',
    bundler: 'webpack',
    option: '--custom-webpack',
    reason: 'The dev script runs `next dev --custom-webpack`.',
  },
  {
    dev: 'next dev',
    version: '16.5.3',
    bundler: 'turbopack',
    reason:
      'The dev script names no bundler, and Next 16.5.3 starts with Turbopack by itself.',
  },
  {
    dev: 'next dev',
    version: '15.5.31',
    bundler: 'webpack',
    reason:
      'The dev script names no bundler, and Next 15.5.31 starts with webpack by itself.',
  },
  {
    dev: 'next dev',
    version: undefined,
    bundler: 'turbopack',
    reason:
      'The dev script names no bundler, and a current Next starts with Turbopack by itself.',
  },
  {
    dev: 'prisma generate && pnpm run dev:web',
    scripts: { 'dev:web': 'NODE_ENV=development next dev --webpack' },
    version: '16.5.3',
    bundler: 'webpack',
    option: '--webpack',
    reason: 'The dev script runs `next dev --webpack`.',
  },
  {
    dev: 'concurrently "next dev --webpack" "node worker.js"',
    version: '16.5.3',
    bundler: 'webpack',
    option: '--webpack',
    reason: 'The dev script runs `next dev --webpack`.',
  },
  {
    dev: 'concurrently "next dev -p 4100" "next dev -p 4200"',
    version: '16.5.3',
    bundler: 'turbopack',
    reason:
      'Codebook can read no single bundler from the dev script, and Next 16.5.3 starts with Turbopack by itself.',
    isAssumed: true,
  },
  {
    dev: 'dotenv -- next dev --webpack',
    version: '16.5.3',
    bundler: 'webpack',
    option: '--webpack',
    reason:
      'Codebook cannot follow the dev script, and its text names `--webpack`.',
  },
  {
    dev: 'cross-env FOO=1 my-tool "next dev --turbopack"',
    version: '16.5.3',
    bundler: 'turbopack',
    option: '--turbopack',
    reason:
      'Codebook cannot follow the dev script, and its text names `--turbopack`.',
  },
  {
    dev: 'my-tool "next dev --turbopack" "next dev --webpack"',
    version: '16.5.3',
    bundler: 'turbopack',
    reason:
      'Codebook can read no single bundler from the dev script, and Next 16.5.3 starts with Turbopack by itself.',
    isAssumed: true,
  },
  {
    dev: 'my-tool --webpack-config next.dev.js',
    version: '16.5.3',
    bundler: 'turbopack',
    reason:
      'Codebook can read no single bundler from the dev script, and Next 16.5.3 starts with Turbopack by itself.',
    isAssumed: true,
  },
  {
    dev: 'turbo run dev',
    version: '16.5.3',
    bundler: 'turbopack',
    reason:
      'Codebook can read no single bundler from the dev script, and Next 16.5.3 starts with Turbopack by itself.',
    isAssumed: true,
  },
  {
    dev: 'node scripts/dev.mjs',
    version: '15.5.31',
    bundler: 'webpack',
    reason:
      'Codebook can read no single bundler from the dev script, and Next 15.5.31 starts with webpack by itself.',
    isAssumed: true,
  },
  {
    dev: 'next dev --turbopack --webpack',
    version: '16.5.3',
    bundler: 'turbopack',
    reason:
      'Codebook can read no single bundler from the dev script, and Next 16.5.3 starts with Turbopack by itself.',
    isAssumed: true,
  },
  {
    dev: 'next dev --webpack=true',
    version: '16.5.3',
    bundler: 'turbopack',
    reason:
      'Codebook can read no single bundler from the dev script, and Next 16.5.3 starts with Turbopack by itself.',
    isAssumed: true,
  },
])
  // Value: protects=a learner sees the application as its author starts it, and reads why; fails_when=an option is missed, a script is guessed, or the reason names another cause; no_claim=what a run declares (nextBundlerOf)
  test(`the dev script "${dev}" of Next ${version ?? 'of an unread version'} starts ${bundler}${option ? ` with ${option}` : ' by itself'}`, async (context) => {
    // Act
    const read = await bundlerOf(context, { dev, ...scripts }, version)

    // Assert
    assert.deepEqual(read, {
      bundler,
      reason,
      ...(option === undefined ? {} : { option }),
      ...(isAssumed ? { isAssumed: true } : {}),
    })
  })

for (const dev of [
  'run-p dev:*',
  'run-p dev:next dev:api',
  'npm-run-all --parallel dev:next dev:api',
  'concurrently "npm:dev:*"',
  'concurrently npm:dev:next npm:dev:api',
  'npm run dev:next -- -p 4000',
  'pnpm dev:next -p 4000',
  'pnpm --filter shop run dev:next',
  'pnpm -w dev:next',
  'npm -w shop run dev:next',
  'pnpm exec run-p dev:*',
  'node --run dev:next -- -p 4000',
  'pnpm run --parallel "/^dev:/"',
  'concurrently "npm run dev:next" "npm run dev:css"',
  'run-p "dev:next -- -p 4000" dev:api',
  "npm-run-all --parallel dev:api 'dev:next -- -p 4000'",
  'concurrently "run-p dev:api dev:css" "npm run dev:next"',
  'npm start',
])
  // Value: protects=an application whose next.config needs webpack starts as its author starts it, whatever runner its dev script uses; fails_when=only the text of the dev script is searched, so Next starts with Turbopack and ends; seam=seen with 16.5.3 and a webpack function in next.config
  test(`the dev script "${dev}" starts the bundler of the script it names`, async (context) => {
    // Act
    const read = await bundlerOf(
      context,
      {
        dev,
        start: 'npm run dev:next -- -p 4000',
        'dev:next': 'next dev --webpack',
        'dev:api': 'node api.js',
        'dev:css': 'tailwindcss --watch | cat',
        build: 'next build --turbopack',
      },
      '16.5.3',
    )

    // Assert
    assert.deepEqual(read, {
      bundler: 'webpack',
      option: '--webpack',
      reason:
        'Codebook cannot follow the dev script, and the script `dev:next` that it names runs `next dev --webpack`.',
    })
  })

for (const dev of [
  'npm run next -- -p 4000',
  'pnpm next -p 4000',
  'run-p "next -- -p 4000" api',
])
  // Value: protects=an application whose script for Next is called as Next's own program is; fails_when=the script's name reads as a start of Next without an option, so Next starts with Turbopack against the author's word
  test(`the dev script "${dev}" starts the bundler of the script that is called next`, async (context) => {
    // Act
    const read = await bundlerOf(
      context,
      { dev, next: 'next dev --webpack', api: 'node api.js' },
      '16.5.3',
    )

    // Assert
    assert.deepEqual(read, {
      bundler: 'webpack',
      option: '--webpack',
      reason:
        'Codebook cannot follow the dev script, and the script `next` that it names runs `next dev --webpack`.',
    })
  })

for (const { says, scripts } of [
  {
    says: 'different bundlers',
    scripts: {
      dev: 'run-p dev:*',
      'dev:shop': 'next dev --webpack',
      'dev:docs': 'next dev --turbopack',
    },
  },
  {
    says: 'a bundler and none',
    scripts: {
      dev: 'run-p dev:*',
      'dev:shop': 'next dev --webpack',
      'dev:docs': 'next dev -p 4100',
    },
  },
  {
    says: 'nothing beside two starts of its own, one of them without a bundler',
    scripts: {
      dev: 'concurrently "next dev -p 4100" "next dev --webpack -p 4200"',
    },
  },
  {
    says: 'a script with two such starts',
    scripts: {
      dev: 'npm run dev:all -- --verbose',
      'dev:all': 'next dev -p 4100 & next dev --webpack -p 4200',
    },
  },
  {
    // `next` is the program here; nobody runs the script of that name.
    says: 'other scripts beside a `next dev` of its own',
    scripts: {
      dev: 'concurrently "npm:watch" "next dev"',
      watch: 'node watch.js',
      next: 'next dev --webpack',
    },
  },
  {
    says: 'a script that starts Next beside a `next dev` of its own',
    scripts: {
      dev: 'concurrently "npm:docs" "next dev"',
      docs: 'next dev --webpack',
    },
  },
  {
    says: 'no script that starts Next',
    scripts: {
      dev: 'run-p dev:*',
      'dev:book': 'storybook dev --webpack',
      'other:shop': 'next dev --webpack',
      'dev:shop:slow': 'next dev --webpack',
    },
  },
])
  // Value: protects=a bundler is told only where the project says it; fails_when=one of several scripts is taken for the application's, or a script that the runner leaves out
  test(`a dev script whose runner names ${says} leaves the choice to Next, and the reason says so`, async (context) => {
    // Act
    const read = await bundlerOf(context, scripts, '16.5.3')

    // Assert
    assert.deepEqual(read, {
      bundler: 'turbopack',
      reason:
        'Codebook can read no single bundler from the dev script, and Next 16.5.3 starts with Turbopack by itself.',
      isAssumed: true,
    })
  })

// Value: protects=an application is not started with the bundler of its production build; fails_when=an option of `next build` is taken for one of `next dev`
test('the bundler of a build that runs before Next is not the one of next dev', async (context) => {
  // Act
  const read = await bundlerOf(
    context,
    { dev: 'next build --webpack && next dev --turbopack & node worker.js' },
    '16.5.3',
  )

  // Assert
  assert.equal(read.option, '--turbopack')
})

// Value: protects=an application of Next 15 that its author starts on Turbopack by the variable runs there; fails_when=only options are read, and Next starts with webpack; seam=seen with 15.5.9
test('a dev script that sets TURBOPACK starts Turbopack', async (context) => {
  // Act
  const read = await bundlerOf(
    context,
    { dev: 'TURBOPACK=1 next dev' },
    '15.5.9',
  )

  // Assert
  assert.deepEqual(read, {
    bundler: 'turbopack',
    option: '--turbopack',
    reason: 'The dev script sets `TURBOPACK` for `next dev`.',
  })
})

// Value: protects=the learner reads that Codebook does not start Rspack; fails_when=the reason says that the script names no bundler
test('a dev script that sets NEXT_RSPACK is told as one that Codebook does not start', async (context) => {
  // Act
  const read = await bundlerOf(
    context,
    { dev: 'cross-env NEXT_RSPACK=true next dev' },
    '15.5.9',
  )

  // Assert
  assert.deepEqual(read, {
    bundler: 'webpack',
    reason:
      'The dev script sets `NEXT_RSPACK`, with which Codebook does not start Next, and Next 15.5.9 starts with webpack by itself.',
    isAssumed: true,
  })
})

// Value: protects=a project without a dev script still starts, with the bundler of its Next, and its reason speaks of no script; fails_when=the missing script ends the start or is taken for one that was read
test('a project without a dev script starts with the bundler of its Next', async (context) => {
  // Act
  const read = await bundlerOf(context, { build: 'next build' }, '16.5.3')

  // Assert
  assert.deepEqual(read, {
    bundler: 'turbopack',
    reason:
      'The project has no dev script, and Next 16.5.3 starts with Turbopack by itself.',
    isAssumed: true,
  })
})

// Value: protects=an application on a pre-release of Next starts with the bundler that this very version takes; fails_when=the canaries of 15.6 are taken for one version: the change was taken back in canary 35, 36, 38 and 39; read in Next's sources at each tag
test('Next starts with Turbopack by itself in the versions whose sources say so', () => {
  // Arrange
  const versions = [
    '14.2.35',
    '15.5.31',
    '15.6.0-canary.0',
    '15.6.0-canary.32',
    '15.6.0-canary.33',
    '15.6.0-canary.34',
    '15.6.0-canary.35',
    '15.6.0-canary.36',
    '15.6.0-canary.37',
    '15.6.0-canary.38',
    '15.6.0-canary.39',
    '15.6.0-canary.40',
    '15.6.0-canary.61',
    '16.0.0-beta.0',
    '16.0.0',
    '16.6.0-canary.41',
  ]

  // Act
  const withTurbopack = versions.filter(startsNextWithTurbopack)

  // Assert
  assert.deepEqual(withTurbopack, [
    '15.6.0-canary.33',
    '15.6.0-canary.34',
    '15.6.0-canary.37',
    '15.6.0-canary.40',
    '15.6.0-canary.61',
    '16.0.0-beta.0',
    '16.0.0',
    '16.6.0-canary.41',
  ])
})
