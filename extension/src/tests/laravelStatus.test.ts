import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { promisify } from 'node:util'

import { createPhpStatusCheck } from '../utils/createPhpStatusCheck'
import { leanStatusOf } from '../utils/leanStatusOf'
import { readLaravelReadiness } from '../utils/readLaravelReadiness'
import type { RepositoryAdapterReadiness } from '../utils/readRepositoryAdapterReadiness'
import { readStatusAdapterReadiness } from '../utils/readStatusAdapterReadiness'

import { createHarness } from './helpers'
import { folderWith } from './utils/folderWith'
import { APP_KEY_LINE } from './utils/laravelProject'
import { acceptedPhp, type PhpAnswers, standInPhp } from './utils/standInPhp'

const executeFile = promisify(execFile)

/** The `dev` script of Laravel's starter kits: PHP's server and Vite in one command. */
const WRAPPED_DEV = 'concurrently "php artisan serve" "vite"'
const PHP = {
  ready: true,
  missing: [],
  phpVersion: '8.5.13',
  xdebugVersion: '3.5.3',
  hasComposerFile: true,
}

/** The files of a Laravel application that is set up, in a folder of the repository; without `dev` it has no `package.json`. @example applicationFiles('apps/shop/', 'vite')['apps/shop/artisan'] */
const applicationFiles = (
  folder: string,
  dev?: string,
): Record<string, string> => ({
  [`${folder}artisan`]: '#!/usr/bin/env php\n',
  [`${folder}composer.json`]: '{}',
  [`${folder}vendor/autoload.php`]: '<?php\n',
  [`${folder}vendor/laravel/framework/src/Illuminate/Foundation/Application.php`]:
    "<?php\nclass Application\n{\n    const VERSION = '13.41.0';\n}\n",
  [`${folder}vendor/laravel/framework/src/Illuminate/Foundation/resources/server.php`]:
    '<?php\n',
  [`${folder}public/index.php`]: '<?php\n',
  [`${folder}.env`]: `APP_NAME=Shop\n${APP_KEY_LINE}`,
  ...(dev !== undefined && {
    [`${folder}package.json`]: JSON.stringify({
      private: true,
      scripts: { dev },
      devDependencies: { 'laravel-vite-plugin': '^3.1', vite: '^8.0.0' },
    }),
    [`${folder}resources/views/app.blade.php`]:
      "@vite('resources/js/app.js')\n",
    [`${folder}node_modules/vite/package.json`]: JSON.stringify({
      name: 'vite',
      version: '8.3.5',
      type: 'module',
      exports: { '.': './index.mjs', './package.json': './package.json' },
    }),
    [`${folder}node_modules/vite/index.mjs`]: 'export {}\n',
  }),
})

/** Writes the files into a Git repository and tracks what a project tracks: no `.env`, no installed package. */
async function trackFiles(
  root: string,
  files: Readonly<Record<string, string>>,
): Promise<void> {
  for (const [path, text] of Object.entries({
    ...files,
    '.gitignore': '/vendor\nnode_modules\n.env\n',
  })) {
    await mkdir(dirname(join(root, path)), { recursive: true })
    await writeFile(join(root, path), text)
  }
  await executeFile('git', ['init', '--quiet'], { cwd: root })
  await executeFile('git', ['add', '--all'], { cwd: root })
}

/** Reads the adapters of a repository in the two steps of the status. */
async function readAdapters(
  root: string,
  php: Parameters<typeof readLaravelReadiness>[2] = PHP,
): Promise<RepositoryAdapterReadiness> {
  const adapters = await readStatusAdapterReadiness(
    root,
    process.execPath,
    new AbortController().signal,
  )
  return readLaravelReadiness(root, adapters, php)
}

/** A repository with the given files, removed with the test. */
async function repositoryWith(
  context: TestContext,
  files: Readonly<Record<string, string>>,
): Promise<string> {
  const repository = await folderWith({})
  context.after(() => repository.dispose())
  await trackFiles(repository.folder, files)
  return repository.folder
}

// Value: protects=a chat finds out from codebook_status that Codebook can run a page of this Laravel application, what it lacks for stops in PHP, and where its help stands; fails_when=the service answers without laravel-dev, or the short answer drops its versions, its note or its help; no_claim=how the environment finds the readiness in an editor
test('codebook_status offers laravel-dev for a Laravel application, with its versions, its note on Xdebug and its help', async (context) => {
  // Arrange
  const harness = await createHarness()
  context.after(() => harness.close())
  const { directory, service } = harness
  await trackFiles(directory, applicationFiles('', 'vite'))
  const adapters = await readAdapters(directory, {
    ready: false,
    missing: ['A php-test run needs Xdebug.'],
    phpVersion: '8.5.13',
    laravelPage: {
      missing: [],
      missingForStops: ['PHP 8.5.13 has no Xdebug.'],
    },
    hasComposerFile: true,
  })
  service.environment.prerequisites = async () => ({
    ready: true,
    missing: [],
    profiles: { 'repository-browser': { ready: true, missing: [], adapters } },
  })
  // Act: as an MCP client reads it.
  const lean = JSON.parse(
    JSON.stringify(leanStatusOf(await service.status(), new Set())),
  )
  // Assert
  const { adapters: offered } = lean.profiles[0].prerequisites
  assert.deepEqual(offered['laravel-dev'], {
    ready: true,
    notes: [
      'Stops in the page work, stops in PHP do not: PHP 8.5.13 has no Xdebug.',
    ],
    laravelVersion: '13.41.0',
    phpVersion: '8.5.13',
    rootIsApp: true,
    helpUri: 'codebook://help/laravel-dev',
  })
  assert.equal(offered['vite-dev'].ready, false)
  assert.equal(offered['vite-dev'].startableWith, 'adapter: "laravel-dev"')
})

// Value: protects=an adapter that Codebook learns later reaches every chat without a second list to keep; fails_when=codebook_status leaves out any adapter the environment reports, or shows the repository's private path in its gaps, its notes or those of an app below the root; no_claim=what a short answer keeps of it
test('codebook_status answers with every adapter the environment reports, also one it does not know', async (context) => {
  // Arrange
  const harness = await createHarness()
  context.after(() => harness.close())
  const { directory, service } = harness
  const failure = `EACCES: permission denied, open '${directory}/package.json'`
  const readiness = {
    ready: false,
    missing: [failure],
    notes: [failure],
    packages: [{ packageRoot: 'apps/a', ready: false, missing: [failure] }],
  }
  const names = [
    'next-dev-webpack',
    'vite-dev',
    'react-scripts-dev',
    'expo-web-dev',
    'static-page',
    'laravel-dev',
    'an-adapter-of-tomorrow',
  ]
  service.environment.prerequisites = async () =>
    ({
      ready: true,
      missing: [],
      profiles: {
        'repository-browser': {
          ready: true,
          missing: [],
          adapters: Object.fromEntries(names.map((name) => [name, readiness])),
        },
      },
    }) as unknown as Awaited<
      ReturnType<typeof service.environment.prerequisites>
    >
  // Act
  const status = await service.status()
  // Assert
  const adapters: object =
    Reflect.get(status.profiles[0]?.prerequisites ?? {}, 'adapters') ?? {}
  assert.deepEqual(Object.keys(adapters), names)
  const worded = "EACCES: permission denied, open '<storage>/package.json'"
  for (const [name, answered] of Object.entries(adapters))
    assert.deepEqual(
      answered,
      {
        ready: false,
        missing: [worded],
        notes: [worded],
        packages: [{ packageRoot: 'apps/a', ready: false, missing: [worded] }],
      },
      name,
    )
  assert.equal(readiness.missing[0], failure)
})

// Value: protects=the status says before a start whether this PHP can serve the pages, in the words of a page run; fails_when=a PHP that is too old or runs in a container reads ready, a missing Xdebug blocks a page, or a sentence speaks of php-test; no_claim=the refusal of the start, which its own tests show
test('a PHP that cannot serve the pages is a gap of the application, and one without Xdebug is a note', async (context) => {
  // Arrange
  const root = await repositoryWith(context, applicationFiles('', 'vite'))
  const readWith = async (
    change: (accepted: Required<PhpAnswers>) => PhpAnswers,
  ) => {
    const php = await standInPhp((folder) => change(acceptedPhp(folder)))
    context.after(() => php.dispose())
    const found = await createPhpStatusCheck({
      workspace: root,
      hidePaths: (text) => text.replaceAll(php.folder, '<php>'),
      environment: { PATH: php.path },
      places: { herdFolder: php.at('no-herd') },
    })(10_000)
    const { 'laravel-dev': laravel } = await readAdapters(root, found)
    return {
      ready: laravel?.ready,
      missing: laravel?.missing,
      notes: laravel?.notes,
    }
  }
  // Act
  const complete = await readWith(() => ({}))
  const tooOld = await readWith(({ installation }) => ({
    installation: { ...installation, version: '8.0.30' },
  }))
  const inContainer = await readWith(({ installation }) => ({
    installation: { ...installation, system: 'A system of a container' },
  }))
  const withoutXdebug = await readWith(({ installation }) => ({
    withExtension: {
      [`${String(installation.extensionDirectory)}/xdebug.so`]: installation,
    },
  }))
  // Assert
  assert.deepEqual(complete, { ready: true, missing: [], notes: undefined })
  assert.deepEqual(tooOld, {
    ready: false,
    missing: [
      'The `php` on PATH (<php>/bin/php) is PHP 8.0.30; a Laravel page run needs PHP 8.1 or later.',
    ],
    notes: undefined,
  })
  assert.deepEqual(inContainer, {
    ready: false,
    missing: [
      "The `php` on PATH (<php>/bin/php) runs in a container or on another machine, where Codebook's debugger cannot follow it.",
    ],
    notes: undefined,
  })
  assert.equal(withoutXdebug.ready, true)
  assert.match(
    withoutXdebug.notes?.join() ?? '',
    /^Stops in the page work, stops in PHP do not: PHP 8\.5\.13 \(<php>\/bin\/php\) has no Xdebug: /,
  )
})

// Value: protects=an application of Laravel's starter kits, whose dev script starts PHP and Vite together, can run, and a chat reads what starts its Vite too: devServer.command; fails_when=the script keeps the application from being ready, its note names no way on, or one that lacks something else is called startable; no_claim=that the declared command starts Vite
test('an application whose dev script only wraps Vite says that devServer.command starts it, unless something else is missing', async (context) => {
  // Arrange
  const [wrapped, notInstalled] = await Promise.all([
    repositoryWith(context, applicationFiles('', WRAPPED_DEV)),
    repositoryWith(
      context,
      Object.fromEntries(
        Object.entries(applicationFiles('', WRAPPED_DEV)).filter(
          ([path]) => path !== '.env',
        ),
      ),
    ),
  ])
  // Act
  const { 'laravel-dev': startable } = await readAdapters(wrapped)
  const { 'laravel-dev': incomplete } = await readAdapters(notInstalled)
  // Assert
  assert.equal(startable?.ready, true)
  assert.match(
    startable?.notes?.join() ?? '',
    /^The Vite dev server of this application starts only with `devServer\.command` declared; .*dev script/,
  )
  assert.equal(startable?.startableWith, 'devServer.command')
  assert.equal(incomplete?.ready, false)
  assert.equal(incomplete?.missing.length, 1)
  assert.equal(incomplete?.startableWith, undefined)
})

// Value: protects=a question about an application in a folder of the repository finds that folder, whatever its Vite looks like, and one without any can run; fails_when=one whose dev script wraps Vite or which has no package.json is in no list or not ready, a package that brings an artisan is offered, or vite-dev still offers such a folder; no_claim=PHP in that folder, which the start asks
test('every Laravel application below the root is found by its artisan file', async (context) => {
  // Arrange
  const root = await repositoryWith(context, {
    'package.json': '{ "private": true }',
    ...applicationFiles('apps/web/', 'vite'),
    ...applicationFiles('apps/old/', WRAPPED_DEV),
    ...applicationFiles('apps/blade/'),
    'kit/vendor/skeleton/artisan': '#!/usr/bin/env php\n',
  })
  // Act
  const adapters = await readAdapters(root)
  // Assert
  const { 'laravel-dev': laravel, 'vite-dev': vite } = adapters
  assert.equal(laravel?.ready, false)
  assert.equal(laravel?.rootIsApp, false)
  assert.equal(laravel?.packagesTruncated, false)
  assert.deepEqual(
    laravel?.packages?.map((entry) => [
      entry.packageRoot,
      entry.ready,
      entry.laravelVersion,
      entry.missing.length,
      entry.startableWith,
    ]),
    [
      ['apps/blade', true, '13.41.0', 0, undefined],
      ['apps/old', true, '13.41.0', 0, 'devServer.command'],
      ['apps/web', true, '13.41.0', 0, undefined],
    ],
  )
  assert.deepEqual(
    vite.packages?.filter(
      ({ startableWith }) => startableWith !== 'adapter: "laravel-dev"',
    ),
    [],
  )
})

// Value: protects=a learner who opened the application's own folder of a larger repository hears which folder to open; fails_when=laravel-dev reads ready there although every start is refused, or nothing is said of it; no_claim=the refusal of the source tools (nextPackageDiscovery.test.ts)
test('an application opened below the repository root says which folder to open', async (context) => {
  // Arrange
  const root = await repositoryWith(
    context,
    applicationFiles('services/shop/', 'vite'),
  )
  // Act
  const adapters = await readAdapters(join(root, 'services/shop'))
  // Assert
  const { 'laravel-dev': laravel, 'vite-dev': vite } = adapters
  assert.equal(laravel?.ready, false)
  assert.deepEqual(laravel?.packages, [])
  assert.equal(laravel?.missing.length, 1)
  assert.match(
    laravel?.missing[0] ?? '',
    /Ask the learner to open the "[^"]+" folder \(the repository root\) in the editor; do not retry in this window\..* a Laravel application \(laravel-dev\) then runs from the repository root with packageRoot "services\/shop"\./,
  )
  assert.equal(vite.ready, false)
})

// Value: protects=an application in a folder that is no Git repository, or deep in one, is found too; fails_when=the search asks Git alone or ends at a depth; no_claim=the time that a search without Git may take
test('a Laravel application is found without Git and at any depth', async (context) => {
  // Arrange
  const { folder, dispose } = await folderWith(
    applicationFiles('clients/north/web/shop/', 'vite'),
  )
  context.after(() => dispose())
  // Act
  const { 'laravel-dev': laravel } = await readAdapters(folder)
  // Assert
  assert.deepEqual(
    laravel?.packages?.map(({ packageRoot, ready }) => [packageRoot, ready]),
    [['clients/north/web/shop', true]],
  )
  assert.equal(laravel?.packagesTruncated, false)
})

// Value: protects=a chat knows that a long list of applications is not the whole one; fails_when=the list ends at its limit without a word; no_claim=the order beyond shallow folders first
test('more applications than the list holds are cut with the reason', async (context) => {
  // Arrange
  const root = await repositoryWith(
    context,
    Object.fromEntries(
      Array.from({ length: 51 }, (_, index) => [`shops/s${index}/artisan`, '']),
    ),
  )
  // Act
  const { 'laravel-dev': laravel } = await readAdapters(root)
  // Assert
  assert.equal(laravel?.packages?.length, 50)
  assert.equal(laravel?.packagesTruncated, true)
  assert.equal(laravel?.packagesTruncatedReason, 'limit')
})
