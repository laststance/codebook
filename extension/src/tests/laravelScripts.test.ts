import assert from 'node:assert/strict'
import { linkSync, mkdirSync, symlinkSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { test, type TestContext } from 'node:test'

import { StudyError } from '../errors'
import { listenOnLoopback } from '../ownDebugServer'
import type { LaravelConfiguration } from '../repositoryConfigSchemas'
import { sha256 } from '../runtimeSupport/utils/sha256'
import { chooseLaravelScripts } from '../utils/chooseLaravelScripts'
import { filesBelow } from '../utils/filesBelow'
import { hasLaravelBuild } from '../utils/hasLaravelBuild'
import { resolveLaravelPackage } from '../utils/resolveLaravelPackage'
import { usesLaravelVite } from '../utils/usesLaravelVite'

import { folderWith } from './utils/folderWith'
import {
  BUILT_FILES,
  CART_SOURCE,
  laravelDeclaration,
  LARAVEL_PROJECT,
  LARAVEL_VITE_FILES,
  WITHOUT_VITE,
} from './utils/laravelProject'

const PACKAGE = LARAVEL_VITE_FILES['package.json']
const NO_PLUGIN = '{"devDependencies":{"vite":"^8.0.0"}}'
/** An application whose Vite is named in its files and not installed. */
const NOT_INSTALLED = {
  'node_modules/vite/package.json': undefined,
  'node_modules/vite/index.mjs': undefined,
}

/** A folder with these files (`undefined` leaves one out), removed with the test. */
async function folderOf(
  context: TestContext,
  files: Record<string, string | undefined>,
) {
  const project = await folderWith(
    Object.fromEntries(
      Object.entries(files).flatMap(([name, text]) =>
        text === undefined ? [] : [[name, text]],
      ),
    ),
  )
  context.after(() => project.dispose())
  return project
}

/** A declaration whose stop of the page stands in this file, at its second line. */
const stopIn = (
  path: string,
  text: string,
  changes: Record<string, unknown> = {},
): LaravelConfiguration =>
  laravelDeclaration([], {
    source: { path, hash: sha256(text), line: 2, column: 1 },
    ...changes,
  })

/** What the plan would start for an application with these files, or its refusal as reason and sentence. */
async function choiceFor(
  context: TestContext,
  files: Record<string, string | undefined>,
  configuration?: LaravelConfiguration,
  /** Makes what plain files cannot say, such as a link. */
  prepare?: (at: (path: string) => string) => void,
) {
  const project = await folderOf(context, { ...LARAVEL_PROJECT, ...files })
  prepare?.(project.at)
  return chooseLaravelScripts({
    application: await resolveLaravelPackage(project.folder, undefined),
    configuration,
    node: process.execPath,
    signal: context.signal,
  }).then(
    ({ scripts, hotFile, notes }) => ({ ...scripts, hot: hotFile.kind, notes }),
    (error: unknown) => {
      assert.ok(error instanceof StudyError, String(error))
      return `${String(error.details?.reason)}: ${error.message}`
    },
  )
}

/** A dev server of the learner's own that answers, and an address where none does. */
async function devServers(context: TestContext) {
  const server = createServer((_request, response) => response.end())
  const gone = createServer()
  context.after(() => server.close())
  const running = `http://127.0.0.1:${await listenOnLoopback(server)}`
  const left = `http://127.0.0.1:${await listenOnLoopback(gone)}`
  await new Promise((resolve) => gone.close(resolve))
  return { running, left }
}

// Value: protects=an application of plain pages, Livewire or an API starts no Vite although every new Laravel project names one in its package.json; fails_when=the plugin alone counts, a package's own templates or a test count, or a way to write it is missed; no_claim=a page that builds the directive's name while it runs
test('an application uses Vite when it has the plugin and one of its own pages or classes names Vite', async (context) => {
  // Arrange
  const cases: [string, Record<string, string>, boolean][] = [
    ['plain pages', { 'resources/views/a.blade.php': '<h1>Hi</h1>' }, false],
    ['no template at all', { 'routes/api.php': '<?php\n' }, false],
    ['@vite', { 'resources/views/a.blade.php': "@vite('a.js')" }, true],
    [
      'the class',
      { 'app/View/Head.php': "<?php\necho Vite::asset('a.png');\n" },
      true,
    ],
    [
      'an admin panel',
      { 'app/Panel.php': "<?php\n$panel->viteTheme('a.css');\n" },
      true,
    ],
    [
      'a module of the project',
      { 'modules/shop/views/a.blade.php': '@viteReactRefresh' },
      true,
    ],
    [
      'code that is not its own',
      {
        'vendor/kit/a.blade.php': "@vite('a.js')",
        'modules/shop/vendor/kit/a.blade.php': "@vite('a.js')",
        'storage/framework/views/1.php': '<?php Vite::asset(1);',
        'tests/PageTest.php': '<?php Vite::fake();',
        '.cache/a.php': '<?php Vite::asset(1);',
      },
      false,
    ],
    ['an address', { 'app/Mail.php': "<?php $a = 'team@vitess.test';" }, false],
  ]
  // Act
  const answers = await Promise.all(
    cases.map(async ([name, files]) => {
      const { folder } = await folderOf(context, {
        'package.json': PACKAGE,
        ...files,
      })
      return [name, await usesLaravelVite(folder)]
    }),
  )
  const page = { 'resources/views/a.blade.php': "@vite('a.js')" }
  const byManifest = await Promise.all(
    [
      page,
      { ...page, 'package.json': NO_PLUGIN },
      { ...page, 'package.json': '{ broken' },
      {
        ...page,
        'package.json': NO_PLUGIN,
        'vite.config.js': "import laravel from 'laravel-vite-plugin'\n",
      },
    ].map(async (files) =>
      usesLaravelVite((await folderOf(context, files)).folder),
    ),
  )
  // Assert
  assert.deepEqual(
    answers,
    cases.map(([name, , uses]) => [name, uses]),
  )
  assert.deepEqual(byManifest, [false, false, true, true])
})

// Value: protects=a page whose own template asks for Vite gets it, and one that only speaks of it needs none; fails_when=templates that a package published for the project to change are skipped with the packages, or a comment that Blade or PHP leaves out counts; no_claim=a comment behind code on the same line of PHP
test('a published template that names Vite counts, and a comment does not', async (context) => {
  // Arrange
  const cases: [string, Record<string, string>, boolean][] = [
    [
      'a published template',
      { 'resources/views/vendor/kit/layout.blade.php': "@vite('a.js')" },
      true,
    ],
    [
      'pages about vendors',
      { 'resources/views/admin/vendor/index.blade.php': "@vite('a.js')" },
      true,
    ],
    [
      'a comment of Blade',
      { 'resources/views/a.blade.php': "{{-- once:\n@vite('a.js') --}}<h1>Hi" },
      false,
    ],
    [
      'code between two comments',
      { 'resources/views/a.blade.php': "{{-- a --}}@vite('a.js'){{-- b --}}" },
      true,
    ],
    [
      'a comment without an end',
      { 'resources/views/a.blade.php': "{{-- a --}}{{-- @vite('a.js')" },
      true,
    ],
    [
      'a comment of HTML, whose directives Blade runs',
      { 'resources/views/a.blade.php': "<!-- @vite('a.js') -->" },
      true,
    ],
    [
      'a directive that is shown',
      { 'resources/views/a.blade.php': "<code>@@vite('a.js')</code>" },
      false,
    ],
    [
      'comments of PHP',
      {
        'app/Panel.php':
          "<?php\n/**\n * @see \\Illuminate\\Foundation\\Vite\n */\n// $panel->viteTheme('a.css');\n",
      },
      false,
    ],
    [
      'comments of PHP on one line, before and behind code',
      {
        'app/Panel.php':
          "<?php\n/* Vite::asset('a.png') */ $a = 1; # $panel->viteTheme('a.css');\n",
      },
      false,
    ],
    [
      'a comment of PHP in a template',
      {
        'resources/views/a.blade.php':
          '<?php // Vite::asset(\'a.png\')\n?>\n<a href="https://a.test">Hi</a>',
      },
      false,
    ],
    [
      'a comment in a block of PHP by its directives',
      {
        'resources/views/a.blade.php':
          '@php\n(new Tracker())->record();\n// Vite::asset(\'a.png\')\n@endphp\n<a href="https://a.test">Hi</a>',
      },
      false,
    ],
    [
      'a directive behind a block of PHP by its directives',
      {
        'resources/views/a.blade.php':
          "@php($b = 1) @php /* a */ @endphp <b>//</b> @vite('a.js')",
      },
      true,
    ],
    [
      'code in a block of PHP by its directives',
      {
        'resources/views/a.blade.php':
          "@php /* a */ $icon = Vite::asset('a.png'); @endphp",
      },
      true,
    ],
    [
      'a directive behind an address in a template with PHP of its own',
      {
        'resources/views/a.blade.php':
          '<?php /* a */ ?>\n<a href="https://a.test">Hi</a>@vite(\'a.js\')',
      },
      true,
    ],
    [
      'code of PHP between comments',
      { 'app/Head.php': "<?php\n/* a */ echo Vite::asset('a.png'); // b\n" },
      true,
    ],
    [
      'code of PHP beside an address',
      {
        'app/Head.php':
          "<?php\necho 'https://shop.test' . Vite::asset('a.png');\n",
      },
      true,
    ],
  ]
  // Act
  const answers = await Promise.all(
    cases.map(async ([name, files]) => {
      const { folder } = await folderOf(context, {
        'package.json': PACKAGE,
        ...files,
      })
      return [name, await usesLaravelVite(folder)]
    }),
  )
  // Assert
  assert.deepEqual(
    answers,
    cases.map(([name, , uses]) => [name, uses]),
  )
})

// Value: protects=the learner of an application below the root of a workspace, whose Vite config only passes on a shared one, is told where the scripts of their page come from; fails_when=the application counts as one without a Vite because its own files do not name the plugin, or its Vite is started although nothing shows the plugin that writes public/hot; no_claim=a config that stands only at the root
test('an application whose Vite config imports a shared one takes its scripts from Vite', async (context) => {
  // Arrange
  const sharing = {
    'package.json':
      '{"scripts":{"dev":"vite"},"devDependencies":{"vite":"^8.0.0"}}',
    'vite.config.js': "export { default } from '../../vite.shared.js'\n",
  }
  // Act
  const withPlugin = await choiceFor(context, {
    ...sharing,
    'node_modules/laravel-vite-plugin/package.json': '{}',
  })
  const withoutPlugin = await choiceFor(context, sharing)
  // Assert
  const none = { publicStopFiles: [], hot: 'absent' }
  assert.deepEqual(
    [withPlugin, withoutPlugin],
    [
      { from: 'dev-server', ...none, notes: [] },
      {
        from: 'public',
        ...none,
        notes: [
          'Codebook does not start the Vite dev server of this project, so a page that uses `@vite` fails until the assets are built (`npm install`, `npm run build`). In detail: `vite.config.js` does not name laravel-vite-plugin, and the plugin is not installed for this application, so Codebook cannot tell whether that Vite would write `public/hot`, by which Laravel finds it.',
        ],
      },
    ],
  )
})

// Value: protects=a large application of plain pages starts no Vite; fails_when=its images and scripts count against the number of PHP files that are looked through; no_claim=one with more than 10,000 PHP files, which counts as using Vite
test('an application with thousands of files that are no PHP is looked through to its end', async (context) => {
  // Arrange
  const application = await folderOf(context, {
    'package.json': PACKAGE,
    'app/Http/Controllers/Home.php': '<?php\n',
    ...Object.fromEntries(
      Array.from({ length: 10_001 }, (_, index) => [`art/${index}.svg`, '']),
    ),
  })
  // Act
  const isUsed = await usesLaravelVite(application.folder)
  // Assert
  assert.equal(isUsed, false)
})

// Value: protects=a project whose pages cannot all be read is not run without the Vite it may need; fails_when=a linked folder of templates or a page of more than 1 MiB counts as one without `@vite`; no_claim=what the linked folder holds
test('an application whose pages cannot all be read counts as using Vite', async (context) => {
  // Arrange
  const templates = await folderOf(context, { 'a.blade.php': '<h1>Hi</h1>' })
  const linked = await folderOf(context, {
    'package.json': PACKAGE,
    'resources/js/a.js': '',
  })
  symlinkSync(templates.folder, linked.at('resources/views'))
  const linkedStorage = await folderOf(context, {
    'package.json': PACKAGE,
    'public/index.php': '<?php\n',
  })
  // `php artisan storage:link` makes this one in every application with uploads.
  symlinkSync(templates.folder, linkedStorage.at('public/storage'))
  const long = await folderOf(context, {
    'package.json': PACKAGE,
    'resources/views/a.blade.php': 'x'.repeat(1_048_577),
  })
  // Act
  const answers = await Promise.all(
    [linked, linkedStorage, long].map(({ folder }) => usesLaravelVite(folder)),
  )
  // Assert
  assert.deepEqual(answers, [true, false, true])
})

// Value: protects=codebook_status answers soon beside a tree of a hundred thousand pictures or empty folders, and such an application does not run without the Vite it may need; fails_when=what is no PHP file ends no search, or a search that was cut counts as one that found nothing; no_claim=how long a look at one entry takes
test('an application with more entries than are looked at counts as using Vite, whatever they are', async (context) => {
  // Arrange
  const pictures = await folderOf(context, {
    'package.json': PACKAGE,
    ...Object.fromEntries(
      Array.from({ length: 30 }, (_, index) => [`art/${index}.svg`, '']),
    ),
  })
  const emptyFolders = await folderOf(context, { 'package.json': PACKAGE })
  for (let index = 0; index < 30; index += 1)
    mkdirSync(emptyFolders.at(`art/${index}`), { recursive: true })
  const folders = [pictures.folder, emptyFolders.folder]
  // Act
  const whole = await Promise.all(
    folders.map((folder) => usesLaravelVite(folder)),
  )
  const cut = await Promise.all(
    folders.map((folder) => usesLaravelVite(folder, { entryLimit: 20 })),
  )
  // Assert
  assert.deepEqual(whole, [false, false])
  assert.deepEqual(cut, [true, true])
})

// Value: protects=a run that was stopped leaves the disk alone, also in a tree of folders that hold no file; fails_when=the end is noticed only at the next file; no_claim=a folder that the system is reading in that moment
test('a search that was stopped looks into no further folder', async (context) => {
  // Arrange
  const project = await folderOf(context, {})
  for (let index = 0; index < 5; index += 1)
    mkdirSync(project.at(`${index}/deeper`), { recursive: true })
  const run = new AbortController()
  const told: string[] = []
  const search = async (): Promise<void> => {
    for await (const { path } of filesBelow(
      project.folder,
      () => false,
      run.signal,
    )) {
      told.push(path)
      if (told.length === 6) run.abort()
    }
  }
  // Act / Assert
  await assert.rejects(search, { name: 'AbortError' })
  assert.equal(told.length, 6)
})

// Value: protects=a learner who cancels a start waits for no search through a large project, and a web root full of uploads holds up no answer of codebook_status and hides no build; fails_when=the search for the build or for a use of Vite goes on after the run was ended, or a build counts as there because the uploads were too many to look for it; no_claim=how long a look at one entry takes
test('the searches for a build and for a use of Vite end with the run and at their limit', async (context) => {
  // Arrange
  const uploads = Object.fromEntries(
    Array.from({ length: 30 }, (_, index) => [`public/up/${index}.png`, '']),
  )
  const project = await folderOf(context, {
    'package.json': PACKAGE,
    'app/Home.php': '<?php\n',
    ...uploads,
  })
  const usual = await folderOf(context, {
    ...uploads,
    'public/build/manifest.json': '{"a.js":{"file":"a-1.js"}}',
    'public/build/a-1.js': '',
  })
  const ended = AbortSignal.abort()
  // Act
  const answers = [
    await hasLaravelBuild(project.folder, undefined, 20),
    await hasLaravelBuild(usual.folder, undefined, 20),
  ]
  // Assert
  assert.deepEqual(answers, [false, true])
  await assert.rejects(hasLaravelBuild(project.folder, ended), {
    name: 'AbortError',
  })
  await assert.rejects(usesLaravelVite(project.folder, { signal: ended }), {
    name: 'AbortError',
  })
})

// Value: protects=a page whose style sheet or picture was deleted is not taken for a built one; fails_when=only the scripts of the manifest are looked for; no_claim=a file that no source names
test('a build counts only with its style sheets and pictures', async (context) => {
  // Arrange
  const files = {
    'public/build/manifest.json':
      '{"a.js":{"file":"assets/a.js","css":["assets/a.css"],"assets":["assets/a.png"]}}',
    'public/build/assets/a.js': '',
    'public/build/assets/a.css': '',
    'public/build/assets/a.png': '',
  }
  const without = (name: keyof typeof files) =>
    Object.fromEntries(Object.entries(files).filter(([key]) => key !== name))
  const projects = await Promise.all(
    [
      files,
      without('public/build/assets/a.css'),
      without('public/build/assets/a.png'),
    ].map((held) => folderOf(context, held)),
  )
  // Act
  const answers = await Promise.all(
    projects.map(({ folder }) => hasLaravelBuild(folder)),
  )
  // Assert
  assert.deepEqual(answers, [true, false, false])
})

// Value: protects=a page without its scripts is not taken for a built one; fails_when=the manifest of a web app's icons counts, or a build in a folder of the project's own name does not; no_claim=whether the build is of today's source
test('an application is built when a folder of its web root holds what vite build writes', async (context) => {
  // Arrange
  const build = '{"a.js":{"file":"assets/a.js"}}'
  const projects = await Promise.all(
    [
      { 'public/build/manifest.json': build, 'public/build/assets/a.js': '' },
      {
        'public/dist/.vite/manifest.json': build,
        'public/dist/assets/a.js': '',
      },
      { 'public/icons/manifest.json': '{"name":"Shop","icons":[{"src":"a"}]}' },
      { 'public/build/manifest.json': 'half a fi' },
      { 'resources/js/a.js': '' },
    ].map((files) => folderOf(context, files)),
  )
  // Act
  const answers = await Promise.all(
    projects.map(({ folder }) => hasLaravelBuild(folder)),
  )
  // Assert
  assert.deepEqual(answers, [true, true, false, false, false])
})

// Value: protects=a built page is not refused because its build lies deep in the web root or has a manifest of another name, and one whose files are gone is not taken for a built one; fails_when=only `public/<folder>/manifest.json` is looked at, a named output is not looked for, or the build of a package counts as the application's; no_claim=a second complete build of the same project
test('a build counts wherever it stands below the web root, and only with its files', async (context) => {
  // Arrange
  const build = '{"a.js":{"file":"assets/a.js"},"b.js":{"file":"assets/b.js"}}'
  const outputs = (folder: string) => ({
    [`${folder}/assets/a.js`]: '',
    [`${folder}/assets/b.js`]: '',
  })
  const projects = await Promise.all(
    [
      {
        'public/assets/build/manifest.json': build,
        ...outputs('public/assets/build'),
      },
      { 'public/bundle/assets.json': build, ...outputs('public/bundle') },
      { 'public/build/manifest.json': build },
      { 'public/build/manifest.json': build, 'public/build/assets/a.js': '' },
      { 'public/build/manifest.json': '{}' },
      {
        'public/vendor/kit/build/manifest.json': build,
        ...outputs('public/vendor/kit/build'),
      },
    ].map((files) => folderOf(context, files)),
  )
  const elsewhere = await folderOf(context, {
    'manifest.json': build,
    ...outputs('.'),
  })
  const linked = await folderOf(context, { 'public/index.php': '<?php\n' })
  symlinkSync(elsewhere.folder, linked.at('public/build'))
  // Act
  const answers = await Promise.all(
    [...projects, linked].map(({ folder }) => hasLaravelBuild(folder)),
  )
  // Assert
  assert.deepEqual(answers, [true, true, false, false, false, false, true])
})

// Value: protects=an application without a Vite runs, and the learner hears nothing of one; fails_when=it is refused with vite-missing, or its run says something of Vite or of public/hot; no_claim=the pages themselves
test('an application whose pages use no Vite runs with the files of its web root, and nothing is said', async (context) => {
  // Arrange
  const { running } = await devServers(context)
  // Act
  const stopInSource = await choiceFor(
    context,
    WITHOUT_VITE,
    stopIn('resources/js/form.tsx', LARAVEL_PROJECT['resources/js/form.tsx']),
  )
  const setup = await choiceFor(context, WITHOUT_VITE)
  const notUsed = await choiceFor(context, {
    'resources/views/app.blade.php': '<h1>Hi</h1>',
    'public/hot': running,
  })
  // Assert
  const alone = {
    from: 'public',
    publicStopFiles: [],
    hot: 'absent',
    notes: [],
  }
  assert.match(String(stopInSource), /^stop-file: No script below `public\/` /)
  assert.deepEqual([setup, notUsed], [alone, alone])
})

// Value: protects=a page of Laravel Mix is not sent to a dead address for its scripts; fails_when=the run starts and the page has no scripts, or a hot server that answers is refused; no_claim=Mix itself
test('an application with Laravel Mix is refused while a dead address stands in its hot file', async (context) => {
  // Arrange
  const { running, left } = await devServers(context)
  const mix = {
    ...WITHOUT_VITE,
    'package.json': '{"devDependencies":{"laravel-mix":"^6.0"}}',
  }
  // Act
  const answers = [
    await choiceFor(context, { ...mix, 'public/hot': running }),
    await choiceFor(context, { ...mix, 'public/hot': left }),
  ]
  // Assert
  assert.deepEqual(answers, [
    { from: 'public', publicStopFiles: [], hot: 'in-use', notes: [] },
    'hot-file-left: `public/hot` names a dev server that does not answer any more, and Laravel would send the page there for its scripts. Delete that file, then start again. Nothing of the project was run.',
  ])
})

// Value: protects=a learner whose Vite Codebook cannot start still sees their page run, and hears what it takes instead; fails_when=the run is refused although no stop needs Vite, or the note leaves out the reason or the step; no_claim=that the page works without its scripts
test('a Vite that cannot be started keeps no run from starting whose stops need none', async (context) => {
  // Arrange
  const { running } = await devServers(context)
  const reason =
    'In detail: Install the workspace dependencies, including vite, before using vite-dev (the vite package does not resolve from the package root).'
  const inPublic = {
    ...NOT_INSTALLED,
    'public/js/cart.js': CART_SOURCE,
  }
  const publicStop = stopIn('public/js/cart.js', CART_SOURCE)
  // Act
  const answers = [
    await choiceFor(context, inPublic, publicStop),
    await choiceFor(
      context,
      { ...NOT_INSTALLED, ...BUILT_FILES },
      stopIn('resources/js/cart.js', CART_SOURCE),
    ),
    await choiceFor(
      context,
      { ...inPublic, 'public/hot': running },
      publicStop,
    ),
  ]
  // Assert
  assert.deepEqual(answers, [
    {
      from: 'public',
      publicStopFiles: ['public/js/cart.js'],
      hot: 'absent',
      notes: [
        `Codebook does not start the Vite dev server of this project, so a page that uses \`@vite\` fails until the assets are built (\`npm install\`, \`npm run build\`). ${reason}`,
      ],
    },
    {
      from: 'public',
      publicStopFiles: [],
      hot: 'absent',
      notes: [
        `Codebook does not start the Vite dev server of this project, so the page runs with the assets that were built last. ${reason}`,
      ],
    },
    {
      from: 'public',
      publicStopFiles: ['public/js/cart.js'],
      hot: 'in-use',
      notes: [
        `Codebook does not start the Vite dev server of this project, so the page takes its scripts from the dev server that runs at ${running}. ${reason}`,
      ],
    },
  ])
})

// Value: protects=a stop that only the dev server could show is refused before the learner is asked, with what is in the way; fails_when=the run starts and never pauses, or is refused without the reason; no_claim=each gap of Vite, which viteWorkspace.test.ts has
test('a stop in a script that only Vite serves needs a Vite that can be started', async (context) => {
  // Arrange
  const { running, left } = await devServers(context)
  const files = { ...NOT_INSTALLED, 'resources/js/cart.js': CART_SOURCE }
  const stop = stopIn('resources/js/cart.js', CART_SOURCE)
  // Act
  const answers = [
    await choiceFor(context, files, stop),
    await choiceFor(
      context,
      { ...NOT_INSTALLED, ...BUILT_FILES, 'public/hot': running },
      stop,
    ),
    await choiceFor(context, { ...files, 'public/hot': left }, stop),
  ]
  // Assert
  const refusal =
    'vite-missing: A stop of the page needs the Vite dev server of ".", and Codebook cannot start it: Install the workspace dependencies, including vite, before using vite-dev (the vite package does not resolve from the package root). Nothing of the project was run.'
  assert.equal(answers[0], refusal)
  assert.equal(answers[1], refusal)
  assert.match(String(answers[2]), /^hot-file-left: /)
})

// Value: protects=a chat that asks for the built assets gets them, and one that does not gets the dev server; fails_when=a build that lies there takes the dev server's place unasked, or the page would load something else than the build; no_claim=whether the build is of today's source
test('the built assets are used when the chat asks for them, and then nothing else serves the page', async (context) => {
  // Arrange
  const { running, left } = await devServers(context)
  const asked = stopIn('resources/js/cart.js', CART_SOURCE, { assets: 'built' })
  // Act
  const answers = [
    await choiceFor(context, BUILT_FILES, asked),
    await choiceFor(
      context,
      BUILT_FILES,
      stopIn('resources/js/cart.js', CART_SOURCE),
    ),
    await choiceFor(context, { 'resources/js/cart.js': CART_SOURCE }, asked),
    await choiceFor(context, { ...BUILT_FILES, 'public/hot': running }, asked),
    await choiceFor(context, { ...BUILT_FILES, 'public/hot': left }, asked),
  ]
  // Assert
  const none = { publicStopFiles: [], hot: 'absent', notes: [] }
  assert.deepEqual(answers.slice(0, 2), [
    { from: 'public', ...none },
    { from: 'dev-server', ...none },
  ])
  assert.equal(
    answers[2],
    'assets-missing: assets is "built", and "." has no built assets (`public/build/manifest.json`). Run `npm run build` in that folder, or leave assets out, then start again. Nothing of the project was run.',
  )
  assert.equal(
    answers[3],
    `dev-server-running: A Vite dev server runs for this project at ${running} (\`public/hot\`), so Laravel takes the scripts of the page from it and not from the built assets. Stop it (Ctrl+C where \`composer dev\` or \`npm run dev\` runs), then start again. Nothing of the project was run.`,
  )
  assert.match(String(answers[4]), /^hot-file-left: /)
})

// Value: protects=the learner who asked for the built page does not get the scripts of a dev server of Laravel Mix; fails_when=the run starts and says nothing while `mix watch --hot` runs; no_claim=Mix itself
test('the built page of an application with Laravel Mix is refused while its dev server runs', async (context) => {
  // Arrange
  const { running, left } = await devServers(context)
  const mix = {
    ...WITHOUT_VITE,
    'package.json': '{"devDependencies":{"laravel-mix":"^6.0"}}',
    'public/js/cart.js': CART_SOURCE,
  }
  const asked = stopIn('public/js/cart.js', CART_SOURCE, { assets: 'built' })
  // Act
  const answers = [
    await choiceFor(context, { ...mix, 'public/hot': running }, asked),
    await choiceFor(context, { ...mix, 'public/hot': left }, asked),
    await choiceFor(context, mix, asked),
    // In a workspace the package can stand above the application, whose own file tells Mix what to build.
    await choiceFor(
      context,
      {
        ...mix,
        'package.json': '{}',
        'webpack.mix.js': "require('laravel-mix')\n",
        'public/hot': running,
      },
      asked,
    ),
  ]
  // Assert
  assert.equal(
    answers[0],
    `dev-server-running: A dev server of Laravel Mix runs for this project at ${running} (\`public/hot\`), so Laravel takes the scripts of the page from it and not from the built assets. Stop it (Ctrl+C where \`npm run hot\` runs), then start again. Nothing of the project was run.`,
  )
  assert.equal(answers[3], answers[0])
  assert.match(String(answers[1]), /^hot-file-left: /)
  assert.deepEqual(answers[2], {
    from: 'public',
    publicStopFiles: ['public/js/cart.js'],
    hot: 'absent',
    notes: [],
  })
})

// Value: protects=the learner who asked for the built page does not get a dev server's scripts because public/hot is a link; fails_when=a hot file that Laravel reads and Codebook does not counts as none; no_claim=what the link leads to
test('a page whose hot file cannot be read is refused where Laravel would follow it, and only there', async (context) => {
  // Arrange
  const { running } = await devServers(context)
  const asked = stopIn('resources/js/cart.js', CART_SOURCE, { assets: 'built' })
  const files = { ...BUILT_FILES, 'storage/vite.hot': running }
  const mix = {
    ...WITHOUT_VITE,
    'package.json': '{"devDependencies":{"laravel-mix":"^6.0"}}',
    'storage/vite.hot': running,
  }
  const linked = (at: (path: string) => string): void =>
    symlinkSync(at('storage/vite.hot'), at('public/hot'))
  // Act
  const answers = [
    await choiceFor(context, files, asked, linked),
    await choiceFor(context, files, asked, (at) =>
      linkSync(at('storage/vite.hot'), at('public/hot')),
    ),
    await choiceFor(context, files, asked, (at) =>
      writeFileSync(at('public/hot'), 'x'.repeat(4_097)),
    ),
    await choiceFor(context, { ...files, ...NOT_INSTALLED }, undefined, linked),
    await choiceFor(context, mix, undefined, linked),
    // Laravel asks for a file: a folder is none, and neither is a link that leads nowhere.
    await choiceFor(context, files, asked, (at) => mkdirSync(at('public/hot'))),
    await choiceFor(context, files, asked, (at) =>
      symlinkSync(at('storage/gone'), at('public/hot')),
    ),
  ]
  // Assert
  const refusal =
    'web-root: `public/hot` of this project is a link or no ordinary file, and Laravel takes the scripts of the page from the address in it. Codebook does not read such a file, so it cannot tell where they would come from. Remove it, then start again. Nothing of the project was run.'
  const built = {
    from: 'public',
    publicStopFiles: [],
    hot: 'absent',
    notes: [],
  }
  assert.deepEqual(answers, [...Array(5).fill(refusal), built, built])
})

// Value: protects=a page with Vite's modules and a script of its own in the web root can stop in both; fails_when=the script that PHP serves is looked for at Vite, or a line of it without code is found out only after the question; no_claim=the browser's debugger
test('beside a dev server a stop below the web root is one in a file that PHP serves', async (context) => {
  // Arrange
  const text = 'const rate = 2\n\nconst sum = 3 * rate\n'
  const files = { 'public/js/cart.js': text }
  const at = (line: number): LaravelConfiguration =>
    laravelDeclaration([], {
      source: {
        path: 'public/js/cart.js',
        hash: sha256(text),
        line,
        column: 1,
      },
    })
  // Act
  const [code, empty] = [
    await choiceFor(context, files, at(3)),
    await choiceFor(context, files, at(2)),
  ]
  // Assert
  assert.deepEqual(code, {
    from: 'dev-server',
    publicStopFiles: ['public/js/cart.js'],
    hot: 'absent',
    notes: [],
  })
  assert.equal(
    empty,
    'stop-line: "public/js/cart.js" holds no code on line 2. Take a line where a statement begins. Nothing of the project was run.',
  )
})
