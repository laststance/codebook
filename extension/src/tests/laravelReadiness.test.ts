import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rename, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'

import { discoverLaravelApplications } from '../utils/discoverLaravelApplications'
import { discoverSignInPaths } from '../utils/discoverSignInPaths'
import { readLaravelReadiness } from '../utils/readLaravelReadiness'
import type {
  RepositoryAdapterReadiness,
  ViteAdapterReadiness,
} from '../utils/readRepositoryAdapterReadiness'
import { repositoryBrowserStartPrerequisites } from '../utils/repositoryBrowserStartPrerequisites'

import { APP_KEY_LINE, LARAVEL_VITE_FILES } from './utils/laravelProject'
import { removeTestFolder } from './utils/removeTestFolder'

/** The files of an application that is set up, relative to its folder. */
const APPLICATION: Readonly<Record<string, string>> = {
  artisan: '#!/usr/bin/env php\n',
  'vendor/autoload.php': '<?php\n',
  'vendor/laravel/framework/src/Illuminate/Foundation/Application.php':
    "<?php\nclass Application\n{\n    const VERSION = '13.41.0';\n}\n",
  'vendor/laravel/framework/src/Illuminate/Foundation/resources/server.php':
    '<?php\n',
  'public/index.php': '<?php\n',
  '.env': `APP_NAME=Shop\n${APP_KEY_LINE}`,
}

/** Makes a repository that holds the given files. */
async function repository(
  context: TestContext,
  files: Readonly<Record<string, string>>,
): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'codebook-laravel-ready-'))
  context.after(() => removeTestFolder(root))
  for (const [path, contents] of Object.entries(files)) {
    await mkdir(join(root, path, '..'), { recursive: true })
    await writeFile(join(root, path), contents)
  }
  return root
}

/** The files of {@link APPLICATION} in a folder of the repository. @example applicationIn('apps/shop')['apps/shop/artisan'] */
const applicationIn = (folder: string): Record<string, string> =>
  Object.fromEntries(
    Object.entries(APPLICATION).map(([path, contents]) => [
      `${folder}/${path}`,
      contents,
    ]),
  )

/** A Vite that could start in the root, with the apps it found below it. */
const VITE: ViteAdapterReadiness = {
  ready: true,
  installed: true,
  version: '8.3.8',
  supportedMajor: 8,
  supportedMajors: [4, 5, 6, 7, 8],
  yarnPnp: false,
  missing: [],
  rootIsApp: true,
  packages: [],
  packagesTruncated: false,
}
/** The readiness of every adapter in a repository whose Vite reads as given; the others find no app of theirs. */
const adaptersWith = (
  vite: ViteAdapterReadiness,
): RepositoryAdapterReadiness => ({
  'next-dev-webpack': { ready: false, missing: ['No Next.'] },
  'vite-dev': vite,
  'react-scripts-dev': {
    ready: false,
    installed: false,
    missing: ['not-a-react-scripts-app'],
    startScript: { form: 'absent' },
  },
  'expo-web-dev': {
    ready: false,
    installed: false,
    missing: ['not-an-expo-app'],
    supportedMajors: [57, 58],
  },
  'static-page': {
    ready: false,
    missing: ['no-entry-page'],
    entry: 'index.html',
  },
})
const PHP = {
  ready: true,
  missing: [],
  phpVersion: '8.5.13',
  xdebugVersion: '3.5.3',
  hasComposerFile: true,
}

// Value: protects=a chat asked about a page of a Laravel application starts the application and not its Vite alone, whose address shows no page; fails_when=vite-dev stays ready in such a folder, laravel-dev is not ready for one that is set up, or the versions are missing; no_claim=that the run succeeds
test('a folder with artisan is ready for laravel-dev, and vite-dev says which adapter starts it', async (context) => {
  // Arrange
  const root = await repository(context, APPLICATION)
  // Act
  const { 'laravel-dev': laravel, 'vite-dev': vite } =
    await readLaravelReadiness(root, adaptersWith(VITE), PHP)
  // Assert
  assert.deepEqual(laravel, {
    ready: true,
    rootIsApp: true,
    laravelVersion: '13.41.0',
    phpVersion: '8.5.13',
    xdebugVersion: '3.5.3',
    missing: [],
    packages: [],
  })
  assert.equal(vite.ready, false)
  assert.equal(vite.rootIsApp, false)
  assert.equal(vite.startableWith, 'adapter: "laravel-dev"')
  assert.deepEqual(vite.missing, [
    'This folder holds a Laravel application (`artisan`), whose pages PHP serves. Use the adapter laravel-dev.',
  ])
})

// Value: protects=the learner hears before a start what the application still lacks, and what they do about it; fails_when=a missing package folder or .env file, or a cached configuration reads ready, a gap names no step, or a Vite that no page uses counts as one; no_claim=the refusals of the start itself, which checks again
test('an application that is not set up says what the learner does first', async (context) => {
  // Arrange
  const root = await repository(context, {
    artisan: '#!/usr/bin/env php\n',
    'public/index.php': '<?php\n',
    'bootstrap/cache/config.php': '<?php return [];\n',
  })
  const withoutVite = {
    ...VITE,
    ready: false,
    missing: ['Install vite in the repository.'],
  }
  // Act
  const { 'laravel-dev': laravel } = await readLaravelReadiness(
    root,
    adaptersWith(withoutVite),
    PHP,
  )
  // Assert
  assert.equal(laravel?.ready, false)
  assert.equal(laravel?.laravelVersion, undefined)
  assert.equal(laravel?.notes, undefined)
  assert.deepEqual(laravel?.missing, [
    'The PHP packages are not installed (`vendor/autoload.php` is missing): the learner runs `composer install` in the folder of the application.',
    'The application has no `.env` file: the learner sets it up as its README says.',
    "Laravel's configuration is cached (`bootstrap/cache/config.php`), so the application does not read its .env file: the learner runs `php artisan config:clear`.",
  ])
})

/** Where the framework lies in {@link APPLICATION}. */
const FRAMEWORK = 'vendor/laravel/framework/src/Illuminate/Foundation'

/** What the status says of an application with these files at the repository's root. */
async function readinessOf(root: string) {
  const { 'laravel-dev': laravel } = await readLaravelReadiness(
    root,
    adaptersWith(VITE),
    PHP,
  )
  return laravel
}

// Value: protects=a chat that reads ready gets a start, because the status looks at the same files as the start does; fails_when=an application whose framework or whose server script is missing reads ready, and its start is refused after the chat promised a run; no_claim=PHP, the database and a dev server that runs, which only the start asks
test('an application without its framework or its server script does not read ready', async (context) => {
  // Arrange
  const { [`${FRAMEWORK}/Application.php`]: _application, ...noFramework } =
    APPLICATION
  const { [`${FRAMEWORK}/resources/server.php`]: _script, ...noScript } =
    APPLICATION
  // Act
  const withoutFramework = await readinessOf(
    await repository(context, noFramework),
  )
  const withoutScript = await readinessOf(await repository(context, noScript))
  // Assert
  assert.equal(withoutFramework?.ready, false)
  assert.deepEqual(withoutFramework?.missing, [
    'The Laravel framework is not installed below `vendor/`: the learner runs `composer install` in the folder of the application.',
  ])
  assert.equal(withoutScript?.ready, false)
  assert.deepEqual(withoutScript?.missing, [
    "The application has no `server.php` for PHP's web server, neither of its own nor in the framework: the learner runs `composer install` in its folder.",
  ])
})

// Value: protects=a learner whose application has no key is told the command before a start, and one whose page needs none gets a run; fails_when=an empty key keeps a page of `routes/api.php` or of the web root from running, or nothing is said of it; no_claim=which page needs the key
test('an application without its key reads ready, with the command that makes one for a page that has a session', async (context) => {
  // Arrange
  const root = await repository(context, {
    ...APPLICATION,
    '.env': 'APP_KEY=\n',
  })
  // Act
  const laravel = await readinessOf(root)
  // Assert
  assert.equal(laravel?.ready, true)
  assert.deepEqual(laravel?.missing, [])
  assert.deepEqual(laravel?.notes, [
    '`APP_KEY` is empty. Laravel answers every page that has a session, as those of `routes/web.php` have, with an error then: for such a page the learner first runs `php artisan key:generate` in the folder of the application. Other pages run without it.',
  ])
})

// Value: protects=a chat that reads ready gets a start where the project's own settings are what the start refuses; fails_when=a configuration cached at a place that an .env file names, there or in a folder above the application, or an .env file that cannot be read, reads ready; no_claim=what the declaration of a run sets beside them
test('an application whose settings the start would refuse does not read ready', async (context) => {
  // Arrange
  const cache = { 'cache/config.php': '<?php return [];\n' }
  const moved = await repository(context, {
    ...APPLICATION,
    ...cache,
    '.env': `APP_CONFIG_CACHE="cache/config.php"\n${APP_KEY_LINE}`,
  })
  const notThere = await repository(context, {
    ...APPLICATION,
    '.env': `APP_CONFIG_CACHE="cache/config.php"\n${APP_KEY_LINE}`,
  })
  const tooLong = await repository(context, {
    ...APPLICATION,
    '.env': `${APP_KEY_LINE}NOTE=${'x'.repeat(65_536)}\n`,
  })
  const belowRoot = await repository(context, {
    ...applicationIn('apps/shop'),
    'apps/shop/cache/config.php': '<?php return [];\n',
    '.env': 'APP_CONFIG_CACHE=cache/config.php\n',
  })
  const signal = AbortSignal.timeout(10_000)
  // Act
  const answers = [
    await readinessOf(moved),
    await readinessOf(notThere),
    await readinessOf(tooLong),
  ]
  const { packages } = await discoverLaravelApplications(belowRoot, {
    node: undefined,
    timeoutMs: 10_000,
    signal,
  })
  // Assert
  const cached =
    "Laravel's configuration is cached in the file that `APP_CONFIG_CACHE` names in an .env file, so the application takes its settings from there: the learner deletes that file."
  assert.deepEqual(
    [...answers, ...packages].map((answer) => [answer?.ready, answer?.missing]),
    [
      [false, [cached]],
      [true, []],
      [
        false,
        [
          'Codebook could not read ".env": it is over 65536 bytes. It holds settings of the application, and Codebook hides the secrets in them; without it a secret could be shown. Make the file readable, then start again. Nothing of the project was run.',
        ],
      ],
      [false, [cached]],
    ],
  )
})

// Value: protects=an application with a server script of its own, or whose framework is a linked package, reads ready as its start accepts it; fails_when=the status knows the framework's script alone or follows no link; no_claim=what that script does
test('an application with a server script of its own and a linked framework reads ready', async (context) => {
  // Arrange
  const { [`${FRAMEWORK}/resources/server.php`]: _script, ...files } =
    APPLICATION
  const root = await repository(context, { ...files, 'server.php': '<?php\n' })
  await rename(join(root, 'vendor/laravel'), join(root, 'packages'))
  await symlink(join(root, 'packages'), join(root, 'vendor/laravel'))
  // Act
  const laravel = await readinessOf(root)
  // Assert
  assert.equal(laravel?.ready, true)
  assert.equal(laravel?.laravelVersion, '13.41.0')
})

// Value: protects=a learner without Xdebug still gets the page's half of an explanation, and one without PHP is told at once; fails_when=a missing Xdebug blocks a run that needs none, or a missing PHP is only a note; no_claim=the sentences of the PHP check
test('a missing Xdebug is a note and a missing PHP is a gap', async (context) => {
  // Arrange
  const root = await repository(context, {
    ...APPLICATION,
    ...LARAVEL_VITE_FILES,
    'public/hot': 'http://127.0.0.1:5173',
  })
  const withoutXdebug = {
    ready: false,
    missing: ['A php-test run needs Xdebug.'],
    phpVersion: '8.5.13',
    laravelPage: { missing: [], missingForStops: ['PHP has no Xdebug.'] },
    hasComposerFile: true,
  }
  const withoutPhp = {
    ready: false,
    missing: ['No `php` was found on PATH.'],
    hasComposerFile: true,
  }
  // Act
  const [pageOnly, nothing] = await Promise.all(
    [withoutXdebug, withoutPhp].map((php) =>
      readLaravelReadiness(root, adaptersWith(VITE), php),
    ),
  )
  // Assert
  assert.equal(pageOnly?.['laravel-dev']?.ready, true)
  assert.deepEqual(pageOnly?.['laravel-dev']?.notes, [
    'Stops in the page work, stops in PHP do not: PHP has no Xdebug.',
    '`public/hot` is there, so a Vite dev server may be running for this application: the learner stops it before a run starts.',
  ])
  assert.equal(nothing?.['laravel-dev']?.ready, false)
  assert.deepEqual(nothing?.['laravel-dev']?.missing, [
    'No `php` was found on PATH.',
  ])
})

// Value: protects=whoever opens an application of plain pages, Livewire or an API reads that it can run, and nothing of a Vite; whoever has one that Codebook cannot start reads what their pages take instead; fails_when=a Vite that no page uses is named, one that cannot be started keeps the application from being ready, or its note hides the way on; no_claim=what the run does then, which chooseLaravelScripts.test.ts has
test('an application runs without a Vite, and its status speaks of one only where its pages use it', async (context) => {
  // Arrange
  const cannotStart = {
    ...VITE,
    ready: false,
    missing: ['Install vite in the repository.'],
  }
  const wrapped = {
    ...cannotStart,
    missing: ['The dev script starts more than Vite.'],
    startableWith: 'devServer.command',
  }
  const plain = {
    ...APPLICATION,
    'package.json': LARAVEL_VITE_FILES['package.json'],
    'resources/views/shop.blade.php': '<h1>Shop</h1>\n',
    // What another tool left there is no matter of these pages.
    'public/hot': 'http://127.0.0.1:5173',
  }
  const withVite = { ...APPLICATION, ...LARAVEL_VITE_FILES }
  const built = {
    ...withVite,
    'public/build/manifest.json': '{"a.js":{"file":"assets/a.js"}}',
    'public/build/assets/a.js': '',
  }
  const read = async (
    files: Readonly<Record<string, string>>,
    vite: ViteAdapterReadiness,
  ) => {
    const { 'laravel-dev': laravel } = await readLaravelReadiness(
      await repository(context, files),
      adaptersWith(vite),
      PHP,
    )
    return {
      ready: laravel?.ready,
      notes: laravel?.notes,
      startableWith: laravel?.startableWith,
    }
  }
  // Act
  const answers = [
    await read(plain, wrapped),
    await read(withVite, cannotStart),
    await read(built, cannotStart),
    await read(built, wrapped),
  ]
  // Assert
  assert.deepEqual(answers, [
    { ready: true, notes: undefined, startableWith: undefined },
    {
      ready: true,
      notes: [
        'Codebook cannot start the Vite dev server of this application, so a page that uses `@vite` fails until the learner has built the assets (`npm install`, `npm run build`). In detail: Install vite in the repository.',
      ],
      startableWith: undefined,
    },
    {
      ready: true,
      notes: [
        'Codebook cannot start the Vite dev server of this application, so its pages run with the assets that were built last. In detail: Install vite in the repository.',
      ],
      startableWith: undefined,
    },
    {
      ready: true,
      notes: [
        'The Vite dev server of this application starts only with `devServer.command` declared; without it, its pages run with the assets that were built last. In detail: The dev script starts more than Vite.',
      ],
      startableWith: 'devServer.command',
    },
  ])
})

// Value: protects=the learner hears before a start that this PHP is too old for the packages they installed, which would answer every page with an error; fails_when=the status reads ready, or names no version; no_claim=packages without Composer's check
test('a PHP older than the installed packages need is a gap that names both versions', async (context) => {
  // Arrange
  const root = await repository(context, {
    ...APPLICATION,
    'vendor/composer/platform_check.php':
      '<?php\n$issues = array();\nif (!(PHP_VERSION_ID >= 80600)) { $issues[] = 1; }\n',
  })
  // Act
  const { 'laravel-dev': laravel } = await readLaravelReadiness(
    root,
    adaptersWith(VITE),
    PHP,
  )
  // Assert
  assert.equal(laravel?.ready, false)
  assert.deepEqual(laravel?.missing, [
    'The installed packages of this application need PHP 8.6.0 or later, and `php` in its folder is PHP 8.5.13: the learner makes a newer PHP the first one on PATH there, or installs the packages for this one.',
  ])
})

// Value: protects=in a repository of several apps the chat takes the folder the question is about, with the adapter that can start it; fails_when=an application below the root is offered to vite-dev, a plain Vite app beside it is not, or the root reads ready; no_claim=an application without a Vite dev server, which no list names
test('Laravel applications below the root are listed with their folder, and the Vite apps beside them stay as they are', async (context) => {
  // Arrange
  const root = await repository(context, {
    ...applicationIn('apps/shop'),
    'apps/docs/package.json': '{}',
  })
  const entry = { installed: true, ready: true, version: '8.3.8', missing: [] }
  const vite: ViteAdapterReadiness = {
    ...VITE,
    rootIsApp: false,
    packages: [
      { ...entry, packageRoot: 'apps/docs' },
      { ...entry, packageRoot: 'apps/shop' },
    ],
  }
  // Act
  const found = await readLaravelReadiness(root, adaptersWith(vite), PHP)
  // Assert
  assert.deepEqual(found['laravel-dev'], {
    ready: false,
    rootIsApp: false,
    missing: [
      'The repository root holds no `artisan`. The Laravel applications below it are listed in packages: declare the packageRoot of the one the question is about. The run asks for PHP in that folder.',
    ],
    packages: [
      {
        packageRoot: 'apps/shop',
        ready: true,
        laravelVersion: '13.41.0',
        missing: [],
      },
    ],
  })
  assert.equal(found['vite-dev'].ready, true)
  assert.deepEqual(
    found['vite-dev'].packages?.map(({ packageRoot, ready, startableWith }) => [
      packageRoot,
      ready,
      startableWith,
    ]),
    [
      ['apps/docs', true, undefined],
      ['apps/shop', false, 'adapter: "laravel-dev"'],
    ],
  )
})

// Value: protects=the status of every other repository stays word for word what it was; fails_when=a repository without artisan gains an entry or its Vite app changes; no_claim=the other adapters
test('a repository without a Laravel application reads as before', async (context) => {
  // Arrange
  const root = await repository(context, { 'package.json': '{}' })
  // Act
  const adapters = adaptersWith(VITE)
  const found = await readLaravelReadiness(root, adapters, PHP)
  // Assert
  assert.equal(found, adapters)
})

// Value: protects=a start on a Laravel page is judged by the application it declares: not by the Next workspace checks of the profile, nor by a root that holds none; fails_when=the start is refused because Next is not installed, or goes on without Chrome; no_claim=the checks of the application, which the run makes before anything starts
test('a laravel-dev start waits on Chrome and Node alone, never on Next', () => {
  // Arrange
  const prerequisites = (missing: string[]) => ({
    ready: missing.length === 0,
    missing,
    profiles: {
      'repository-browser': {
        ready: false,
        missing: [
          'Install the selected workspace dependencies, including Next.',
        ],
      },
    },
  })
  const judge = (missing: string[]) =>
    repositoryBrowserStartPrerequisites(
      prerequisites(missing),
      'repository-browser',
      { adapter: 'laravel-dev' },
    )
  // Act
  const [complete, withoutChrome] = [judge([]), judge(['Chrome is missing.'])]
  // Assert
  assert.deepEqual(complete, { ready: true, missing: [] })
  assert.deepEqual(withoutChrome, {
    ready: false,
    missing: ['Chrome is missing.'],
  })
})

// Value: protects=the setup of a saved session offers the application's own sign-in page first; fails_when=a route file that names it with or without its slash is missed, a package that brings the page is not known, or a path nobody has is offered; no_claim=a route with a prefix of its own
test('a Laravel application offers the sign-in path its route files name, and /login with a package that brings the page', async (context) => {
  // Arrange
  const named = await repository(context, {
    'routes/web.php':
      "<?php\nRoute::get('/signin', [SessionController::class, 'create']);\n",
    'routes/auth/guest.php': "<?php\nRoute::get('login', fn () => 1);\n",
    'src/login.ts': "const path = '/auth/signin'",
  })
  const byPackage = await repository(context, {
    'routes/web.php': "<?php\nRoute::get('/', fn () => 1);\n",
    'vendor/laravel/fortify/composer.json': '{}',
  })
  // `Auth::routes()` of laravel/ui names no path.
  const byOlderPackage = await repository(context, {
    'routes/web.php': '<?php\nAuth::routes();\n',
    'vendor/laravel/ui/composer.json': '{}',
  })
  const none = await repository(context, {
    'routes/web.php': "<?php\nRoute::get('/logins', fn () => 1);\n",
  })
  const { signal } = new AbortController()
  // Act
  const found = await Promise.all(
    [named, byPackage, byOlderPackage, none].map((root) =>
      discoverSignInPaths(root, 'laravel-dev', signal),
    ),
  )
  // Assert
  assert.deepEqual(found, [
    { paths: ['/login', '/signin'], isCut: false },
    { paths: ['/login'], isCut: false },
    { paths: ['/login'], isCut: false },
    { paths: [], isCut: false },
  ])
})
