import assert from 'node:assert/strict'
import { readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { test, type TestContext } from 'node:test'

import { StudyError } from '../errors'
import { listenOnLoopback } from '../ownDebugServer'
import type { ReadPhpCodeLines } from '../phpDebugTypes'
import { PhpRunSecrets } from '../phpRunSecrets'
import type { LaravelConfiguration } from '../repositoryConfigSchemas'
import {
  type LaravelPlanInput,
  planLaravelRun,
  planLaravelRunAgain,
} from '../utils/planLaravelRun'
import { resolveLaravelPackage } from '../utils/resolveLaravelPackage'

import { folderWith } from './utils/folderWith'
import {
  APP_KEY_LINE,
  CONTROLLER_STOP,
  LARAVEL_PROJECT,
  laravelDeclaration,
  SERVER_SCRIPT,
} from './utils/laravelProject'
import { acceptedPhp, type PhpAnswers, standInPhp } from './utils/standInPhp'

/** An application with these files changed (`undefined` takes one away), a PHP that answers from files, and what a run would plan with. */
async function application(
  context: TestContext,
  options: {
    files?: Record<string, string | undefined>
    answers?: (folder: string) => PhpAnswers
    configuration?: LaravelConfiguration | null
    packageRoot?: string
    readCodeLines?: ReadPhpCodeLines
  } = {},
) {
  const files = Object.entries({ ...LARAVEL_PROJECT, ...options.files })
  const project = await folderWith(
    Object.fromEntries(
      files.flatMap(([name, text]) =>
        text === undefined ? [] : [[name, text]],
      ),
    ),
  )
  context.after(() => project.dispose())
  const php = await standInPhp(options.answers)
  context.after(() => php.dispose())
  const { configuration = laravelDeclaration([CONTROLLER_STOP]) } = options
  const secrets = new PhpRunSecrets((text) => text, 'f00dfeed'.repeat(4))
  const input = async (): Promise<LaravelPlanInput> => ({
    workspace: project.folder,
    package: await resolveLaravelPackage(project.folder, options.packageRoot),
    ...(configuration === null ? {} : { configuration }),
    environment: { PATH: php.path },
    secrets,
    readCodeLines:
      options.readCodeLines ??
      (async (_compiler, { lines }) => ({ codeLines: [...lines] })),
    node: process.execPath,
    signal: context.signal,
  })
  /** A refusal reads as its code, its reason and its sentence. */
  const worded = (error: unknown): string => {
    assert.ok(error instanceof StudyError, String(error))
    // The code of a changed source says it already.
    if (error.code !== 'SOURCE_CHANGED')
      assert.equal(error.details?.sideEffects, 'none')
    return `${error.code} ${String(error.details?.reason)}: ${error.message}`
      .replaceAll(project.folder, '<repo>')
      .replaceAll(php.folder, '<php>')
  }
  return { project, php, secrets, input, worded }
}

/** Plans a run over an application with these changes, and checks that the plan left it as it was. */
async function plan(
  context: TestContext,
  options: Parameters<typeof application>[1] = {},
) {
  const app = await application(context, options)
  const before = readdirSync(app.project.folder, { recursive: true })
  const answer = await app
    .input()
    .then(planLaravelRun)
    .catch((error: unknown) => app.worded(error))
  assert.deepEqual(readdirSync(app.project.folder, { recursive: true }), before)
  return { ...app, answer }
}

const refused = (reason: string, sentence: string): string =>
  `LARAVEL_REFUSED ${reason}: ${sentence} Nothing of the project was run.`

// Value: protects=the learner is asked about this very application, framework and PHP, and the run pauses at the lines PHP says hold code; fails_when=another server script than `artisan serve` takes is started, a stop loses its place among the page's, or something of the project runs for the plan; no_claim=what PHP itself answers
test('an application is known with its framework, its PHP and its stops before the learner is asked', async (context) => {
  // Act
  const { answer, project, php } = await plan(context)

  // Assert
  assert.ok(typeof answer !== 'string', String(answer))
  const { stops, php: planned, ...rest } = answer
  assert.deepEqual(rest, {
    workspace: project.folder,
    packageRoot: project.folder,
    packageRootRelative: '.',
    laravelVersion: '13.41.0',
    serverScript: project.at(
      'vendor/laravel/framework/src/Illuminate/Foundation/resources/server.php',
    ),
    scripts: { from: 'dev-server', publicStopFiles: [] },
    compiledViews: [],
    hotFile: { kind: 'absent' },
    notes: [],
  })
  assert.ok('xdebug' in planned)
  assert.equal(planned.php, php.at('bin/php'))
  assert.equal(planned.xdebug.version, '3.5.3')
  assert.deepEqual(
    stops.map(({ index, realPath, line }) => [index, realPath, line]),
    [[1, project.at('app/OrderController.php'), 6]],
  )
  assert.equal(
    readFileSync(php.at('starts'), 'utf8').includes('artisan'),
    false,
  )
})

// Value: protects=a stop in a component pauses where the chat's declaration or an .env file moves the compiled views; fails_when=one of the two is not looked at; no_claim=a folder that only the application's code names
test('the folders of compiled views are those that the settings and the declaration name', async (context) => {
  // Act
  const { answer } = await plan(context, {
    files: { '.env': 'VIEW_COMPILED_PATH=/var/cache/views\n' },
    configuration: laravelDeclaration([], {
      phpServer: { env: { VIEW_COMPILED_PATH: '/tmp/run/views' } },
    }),
  })

  // Assert
  assert.ok(typeof answer !== 'string', String(answer))
  assert.deepEqual(answer.compiledViews, ['/var/cache/views', '/tmp/run/views'])
})

// Value: protects=an application below the root, with a server script of its own; fails_when=the framework's script is started although the project replaced it, or PHP is asked in the root, where a version manager picks another PHP; no_claim=a saved session, which only the root has
test('an application below the root is planned in its own folder, with its own server script', async (context) => {
  // Arrange
  const below = Object.fromEntries(
    Object.entries(LARAVEL_PROJECT).map(([name, text]) => [
      `apps/web/${name}`,
      text,
    ]),
  )

  // Act
  const { answer, project, php } = await plan(context, {
    files: {
      ...below,
      'apps/web/server.php': SERVER_SCRIPT,
      artisan: undefined,
    },
    packageRoot: 'apps/web',
    configuration: laravelDeclaration([
      { ...CONTROLLER_STOP, path: 'apps/web/app/OrderController.php' },
    ]),
  })

  // Assert
  assert.ok(typeof answer !== 'string', String(answer))
  assert.equal(answer.packageRoot, project.at('apps/web'))
  assert.equal(answer.packageRootRelative, 'apps/web')
  assert.equal(answer.serverScript, project.at('apps/web/server.php'))
  assert.deepEqual(
    readFileSync(php.at('starts'), 'utf8')
      .split('\n')
      .filter((line) => line && !/^\S*\/apps\/web /.test(line)),
    [],
  )
})

// Value: protects=a page run without a PHP stop, and the sign-in of a saved session, on a machine without Xdebug; fails_when=they are refused for an Xdebug they do not use, or PHP is asked about lines; no_claim=none
test('without a stop in PHP the learner’s PHP is enough, and no Xdebug is asked for', async (context) => {
  // Arrange
  const withoutXdebug = (folder: string): PhpAnswers => ({
    installation: {
      ...acceptedPhp(folder).installation,
      extensionDirectory: '/nowhere',
      disabledFunctions: 'proc_open',
    },
  })
  const readCodeLines = () => assert.fail('no stop lies in PHP')

  // Act
  const pageOnly = await plan(context, {
    answers: withoutXdebug,
    configuration: laravelDeclaration([]),
    readCodeLines,
  })
  const noStops = await plan(context, {
    answers: withoutXdebug,
    configuration: null,
    readCodeLines,
  })

  // Assert
  for (const { answer, php } of [pageOnly, noStops]) {
    assert.ok(typeof answer !== 'string', String(answer))
    assert.deepEqual(answer.php, { php: php.at('bin/php'), version: '8.5.13' })
    assert.deepEqual(answer.stops, [])
  }
})

// Value: protects=the learner reads what is missing and the project's own command for it, before anything starts; fails_when=the run fails halfway with a message of PHP, or a folder that is no application is started; no_claim=whether the command works
test('an application that is not set up is refused with what to do', async (context) => {
  // Arrange
  const framework = 'vendor/laravel/framework/src/Illuminate/Foundation'
  const without = async (path: string): Promise<unknown> =>
    (await plan(context, { files: { [path]: undefined } })).answer

  // Act
  const answers = [
    await without('vendor/autoload.php'),
    await without('public/index.php'),
    await without('.env'),
    await without(`${framework}/Application.php`),
    await without(`${framework}/resources/server.php`),
  ]
  const app = await application(context, { files: { artisan: undefined } })
  const noArtisan = await app.input().catch(app.worded)

  // Assert
  assert.equal(
    noArtisan,
    refused(
      'not-laravel',
      '"." has no `artisan` file, so it is no Laravel application. Declare the folder that holds it as packageRoot.',
    ),
  )
  assert.deepEqual(answers, [
    refused(
      'dependencies-missing',
      '"." has no `vendor/autoload.php`. Run `composer install` in that folder, then start again.',
    ),
    refused(
      'web-root',
      '"." has no `public/index.php`. This version of Codebook serves Laravel\'s own web root only.',
    ),
    refused(
      'env-missing',
      '"." has no `.env` file. Set the application up as its README says (`cp .env.example .env`, `php artisan key:generate`, its database), then start again.',
    ),
    refused(
      'dependencies-missing',
      '"." has no installed Laravel framework below `vendor/`. Run `composer install` in that folder, then start again.',
    ),
    refused(
      'dependencies-missing',
      '"." has no `server.php` for PHP\'s web server, neither of its own nor in the framework. Run `composer install` in that folder, then start again.',
    ),
  ])
})

// Value: protects=the question names the database in use, and its password is hidden; fails_when=a cached configuration is started with, wherever the project or the declaration keeps it; no_claim=a configuration that is cached while the run stands
test('a cached configuration is refused, also where a setting or the declaration moves it', async (context) => {
  // Arrange
  const declared = laravelDeclaration([], {
    phpServer: { env: { APP_CONFIG_CACHE: 'storage/config.php' } },
  })

  // Act
  const usual = await plan(context, {
    files: { 'bootstrap/cache/config.php': '<?php return [];\n' },
  })
  const hidden = await plan(context, {
    files: { '.laravel/cache/config.php': '<?php return [];\n' },
  })
  const moved = await plan(context, {
    files: {
      '.env': 'APP_CONFIG_CACHE="cache/config.php"\n',
      'cache/config.php': '<?php return [];\n',
    },
  })
  const byDeclaration = await plan(context, {
    files: { 'storage/config.php': '<?php return [];\n' },
    configuration: declared,
  })
  const notThere = await plan(context, { configuration: declared })

  // Assert
  assert.equal(
    usual.answer,
    refused(
      'config-cached',
      'Laravel\'s configuration is cached (`bootstrap/cache/config.php`), so the application does not read its .env file, and Codebook would name the wrong database and could not hide its password. Run `php artisan config:clear` in ".", then start again.',
    ),
  )
  // Laravel takes a folder `.laravel` in place of `bootstrap`.
  assert.match(
    String(hidden.answer),
    /^LARAVEL_REFUSED config-cached: Laravel's configuration is cached \(`\.laravel\/cache\/config\.php`\), .* Run `php artisan config:clear` in "\."/,
  )
  const elsewhere = refused(
    'config-cached',
    "Laravel's configuration is cached in the file that `APP_CONFIG_CACHE` names in an .env file or in phpServer.env, so the application takes its settings from there, and Codebook would name the wrong database and could not hide its password. Delete that file, then start again.",
  )
  assert.equal(moved.answer, elsewhere)
  assert.equal(byDeclaration.answer, elsewhere)
  assert.ok(typeof notThere.answer !== 'string', String(notThere.answer))
})

// Value: protects=a learner who asks for a line of a template reads which of its lines can pause, and a stop in the class of a component that stands in its template is taken; fails_when=a line that PHP runs from a compiled copy is taken, or the class is refused with it; no_claim=whether the page reaches the line
test('a stop in a Blade template is taken in the class it begins with and refused below it', async (context) => {
  // Arrange
  const files = {
    'resources/views/order.blade.php':
      '<?php\nnew class extends Component {\n    public function save() {\n        $total = 3;\n    }\n}\n?>\n<div>\n    {{ $total }}\n</div>\n',
    'resources/views/plain.blade.php': '<h1>\n  {{ $title }}\n</h1>\n',
  }
  const stopAt = (path: keyof typeof files, line: number) =>
    plan(context, {
      files,
      configuration: laravelDeclaration([{ path, text: files[path], line }]),
      readCodeLines: async () => ({ codeLines: [2, 4, 9] }),
    })

  // Act
  const inClass = await stopAt('resources/views/order.blade.php', 4)
  const below = await stopAt('resources/views/order.blade.php', 9)
  const plain = await stopAt('resources/views/plain.blade.php', 2)

  // Assert
  assert.ok(typeof inClass.answer !== 'string', String(inClass.answer))
  assert.equal(
    below.answer,
    refused(
      'stop-line',
      'Stop 1 cannot pause: "resources/views/order.blade.php" is a Blade template, and PHP runs a compiled copy of its line 9. Only the PHP it begins with (lines 1 to 7), such as the class of a component, runs as it stands there.',
    ),
  )
  assert.equal(
    plain.answer,
    refused(
      'stop-line',
      'Stop 1 cannot pause: "resources/views/plain.blade.php" is a Blade template, and PHP runs a compiled copy of its line 2. Declare a stop in the controller, the component class or the model that the page uses.',
    ),
  )
})

// Value: protects=a stop that would never pause is told before the page is operated, under the place it has in the declaration; fails_when=a line without code, a file that is not there or one PHP cannot read reaches the run, or the sentence names the wrong stop; no_claim=whether the page reaches the line
test('a PHP stop that cannot pause is refused with the nearest lines and its own number', async (context) => {
  // Arrange
  const stopAt = (line: number, path = CONTROLLER_STOP.path) =>
    laravelDeclaration([{ ...CONTROLLER_STOP, path, line }])

  // Act
  const empty = await plan(context, {
    configuration: stopAt(5),
    readCodeLines: async () => ({ codeLines: [4, 6] }),
  })
  const broken = await plan(context, {
    readCodeLines: async () => ({ syntaxError: 'unexpected "{" on line 4' }),
  })
  const missing = await plan(context, {
    configuration: stopAt(6, 'app/Other.php'),
  })
  const twice = await plan(context, {
    configuration: laravelDeclaration([CONTROLLER_STOP, CONTROLLER_STOP]),
  })

  // Assert
  assert.equal(
    empty.answer,
    refused(
      'stop-line',
      'Stop 1 cannot pause: PHP cannot pause at the start of "app/OrderController.php" line 5. The nearest lines where it can are 4 and 6.',
    ),
  )
  assert.equal(
    broken.answer,
    refused(
      'syntax-error',
      'PHP cannot read "app/OrderController.php": unexpected "{" on line 4.',
    ),
  )
  assert.equal(
    missing.answer,
    refused(
      'stop-file',
      'Stop 1 source "app/Other.php" does not resolve inside the opened repository.',
    ),
  )
  assert.equal(
    twice.answer,
    refused(
      'stop-file',
      'Stops 1 and 2 both pause at line 6 of "app/OrderController.php". A line holds one stop: declare the line once and put the inspections of both stops in that stop.',
    ),
  )
})

// Value: protects=a machine without a usable PHP or Xdebug is told what to install, in the words of a page run; fails_when=the sentence speaks of a php-test run, or the application starts and never pauses; no_claim=none
test('a missing or old PHP and a missing Xdebug are told in the words of a page run', async (context) => {
  // Arrange
  const answering =
    (changes: Record<string, unknown>) =>
    (folder: string): PhpAnswers => ({
      installation: { ...acceptedPhp(folder).installation, ...changes },
    })
  const old = answering({ version: '8.0.30' })

  // Act
  const oldForStop = await plan(context, { answers: old })
  const oldForPage = await plan(context, { answers: old, configuration: null })
  const noXdebug = await plan(context, {
    answers: answering({ extensionDirectory: '/nowhere', version: '8.4.99' }),
  })

  // Assert
  assert.equal(
    oldForStop.answer,
    'PREREQUISITE_MISSING undefined: The `php` on PATH (<php>/bin/php) is PHP 8.0.30; a PHP stop needs PHP 8.1 or later. Nothing of the project was run.',
  )
  assert.equal(
    oldForPage.answer,
    'PREREQUISITE_MISSING undefined: The `php` on PATH (<php>/bin/php) is PHP 8.0.30; a Laravel page run needs PHP 8.1 or later. Nothing of the project was run.',
  )
  assert.match(
    String(noXdebug.answer),
    /^PREREQUISITE_MISSING undefined: PHP 8\.4\.99 \(<php>\/bin\/php\) has no Xdebug: /,
  )
})

// Value: protects=a page that has no session runs without a key, and a learner whose page has one finds the command in the notes of the run; fails_when=an empty key refuses the run, nothing is said of it, or an application that names its key another way is told of one; no_claim=a key that Laravel does not accept
test('an application without its key is planned, with a note that names the command', async (context) => {
  // Arrange
  const empty = { '.env': 'APP_NAME=Shop\nAPP_KEY=\n' }
  const keyFrom = (setting: string) =>
    `<?php\nreturn ['cipher' => 'AES-256-CBC', 'key' => ${setting}];\n`

  // Act
  const plans = [
    await plan(context, { files: empty }),
    await plan(context, {
      files: { ...empty, 'config/app.php': keyFrom("env('APP_KEY')") },
    }),
    await plan(context, {
      files: { ...empty, 'config/app.php': keyFrom("env('SHOP_KEY')") },
    }),
    await plan(context),
  ]

  // Assert
  const note =
    '`APP_KEY` is empty. Laravel answers every page that has a session, as those of `routes/web.php` have, with an error then: for such a page the learner first runs `php artisan key:generate` in the folder of the application. Other pages run without it.'
  assert.deepEqual(
    plans.map(({ answer }) =>
      typeof answer === 'string' ? answer : answer.notes,
    ),
    [[note], [note], [], []],
  )
})

// Value: protects=a learner whose PHP is older than their packages allow is told both versions before they are asked; fails_when=the run starts and every page is Composer's error, or a PHP that will do is refused; no_claim=an extension that a package needs
test('a PHP that is too old for the installed packages is a missing prerequisite', async (context) => {
  // Arrange
  const check = (needed: number) => ({
    'vendor/composer/platform_check.php': `<?php\nif (!(PHP_VERSION_ID >= ${needed})) { $issues[] = 1; }\n`,
  })

  // Act
  const tooOld = await plan(context, { files: check(80_600) })
  const willDo = await plan(context, { files: check(80_513) })

  // Assert
  assert.equal(
    tooOld.answer,
    'PREREQUISITE_MISSING undefined: The installed packages of this application need PHP 8.6.0 or later, and `php` in its folder is PHP 8.5.13 (<php>/bin/php). Make a newer PHP the first one on PATH there, or install the packages for this one (`composer install`). Nothing of the project was run.',
  )
  assert.ok(typeof willDo.answer !== 'string', String(willDo.answer))
})

// Value: protects=no secret of the project is shown once the plan stands, and a hole in the mask refuses the run; fails_when=the settings are read after a sentence that quotes one, or an `.env` file that cannot be read is passed over; no_claim=secrets of other files
test('the project’s secrets are known with the plan, and settings that cannot be read refuse it', async (context) => {
  // Arrange
  const password = ['hunter2', 'of', 'the', 'shop'].join('-')

  // Act
  const { answer, secrets } = await plan(context, {
    files: {
      '.env': `APP_NAME=Order\nDB_PASSWORD=${password}\n${APP_KEY_LINE}`,
    },
  })
  const unreadable = await plan(context, {
    files: { '.env.local.php': '<?php return include "x.php";\n' },
  })

  // Assert
  assert.ok(typeof answer !== 'string', String(answer))
  assert.equal(
    secrets.mask.hide(`SQLSTATE: denied for ${password}`),
    'SQLSTATE: denied for [masked]',
  )
  assert.equal(
    unreadable.answer,
    refused(
      'settings-unreadable',
      'Codebook could not read ".env.local.php": it is not the plain array that `composer dump-env` writes. It holds settings of the application, and Codebook hides the secrets in them; without it a secret could be shown. Make the file readable, then start again.',
    ),
  )
})

// Value: protects=what the learner agreed to is what starts, minutes later; fails_when=another PHP, a stop whose file was written, or the learner's own dev server started meanwhile goes unseen; no_claim=what changes after this second look
test('what changed while the learner was asked refuses the start', async (context) => {
  // Arrange
  const server = createServer()
  context.after(() => server.close())
  const port = await listenOnLoopback(server)
  const changedBy = async (
    change: (app: Awaited<ReturnType<typeof application>>) => unknown,
    options: Parameters<typeof application>[1] = {},
  ): Promise<string> => {
    const app = await application(context, options)
    const agreed = await planLaravelRun(await app.input())
    await change(app)
    // Act
    return app
      .input()
      .then((input) => planLaravelRunAgain(input, agreed))
      .then(({ stops }) => `starts with ${stops.length} stop`, app.worded)
  }

  // Assert
  assert.equal(await changedBy(() => undefined), 'starts with 1 stop')
  assert.equal(
    await changedBy(({ php }) =>
      php.answers({
        withExtension: {
          [php.at('extensions/xdebug.so')]: {
            ...acceptedPhp(php.folder).installation,
            xdebugVersion: '3.6.0',
          },
        },
      }),
    ),
    'LARAVEL_SERVER_FAILED binary-changed: The `php` on PATH is no longer as it was when you agreed to PHP 8.5.13 with Xdebug 3.5.3 (<php>/bin/php). It is PHP 8.5.13 with Xdebug 3.6.0 (<php>/bin/php) now. Codebook did not start the application. Start the run again.',
  )
  assert.match(
    await changedBy(({ project }) =>
      writeFileSync(project.at('app/OrderController.php'), '<?php\n'),
    ),
    /^SOURCE_CHANGED undefined: Stop 1 source "app\/OrderController\.php" has SHA-256 /,
  )
  assert.match(
    await changedBy(({ project }) =>
      writeFileSync(project.at('public/hot'), `http://127.0.0.1:${port}`),
    ),
    /^LARAVEL_REFUSED dev-server-running: /,
  )
  // Without a stop in the page either way would run, but not as the question said.
  assert.equal(
    await changedBy(
      ({ project }) => rmSync(project.at('node_modules'), { recursive: true }),
      { configuration: null },
    ),
    'LARAVEL_REFUSED vite-missing: The Vite dev server of the project can no longer be started, as it could when you were asked. Start the run again, so that the question is true. Nothing of the project was run.',
  )
  assert.match(
    await changedBy(({ project }) => rmSync(project.at('.env'))),
    /^LARAVEL_REFUSED env-missing: /,
  )
})

// Value: protects=the learner knows why the address of a dead dev server is gone after the run; fails_when=a file that a killed server left refuses the run, or disappears without a word; no_claim=none
test('an address that a killed dev server left does not keep the run from starting, and the run says so', async (context) => {
  // Arrange
  const server = createServer()
  const port = await listenOnLoopback(server)
  await new Promise((resolve) => server.close(resolve))

  // Act
  const { answer } = await plan(context, {
    files: { 'public/hot': `http://127.0.0.1:${port}` },
  })

  // Assert
  assert.ok(typeof answer !== 'string', String(answer))
  assert.deepEqual(answer.hotFile, {
    kind: 'left',
    text: `http://127.0.0.1:${port}`,
  })
  assert.deepEqual(answer.notes, [
    '`public/hot` names a Vite dev server that does not answer any more. The run replaces it, and it is gone afterwards, as after every dev server that ends by itself.',
  ])
})
