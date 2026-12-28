import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, relative } from 'node:path'
import { test, type TestContext } from 'node:test'

import type { DebugProtocol } from '@vscode/debugprotocol'

import {
  compiledViewFolders,
  LivewireClassCopies,
} from '../livewireClassCopies'

import { folderWith } from './utils/folderWith'
import { phpWithXdebug } from './utils/phpOnThisMachine'
import { valuesAt } from './utils/phpReadings'
import { servePhp } from './utils/phpWebServerUnderXdebug'

/** A component as Livewire 4 has it in one file: a class, then the template it draws. */
const ONE_FILE = `{{-- What a visitor orders. --}}
<?php

new class
{
    public string $title = 'tea';

    public function save(string $by): string
    {
        $written = strlen($this->title);

        return "$by saved $written";
    }
}
?>

<div>
    <button wire:click="save">Save</button>
</div>
`
/** The class of a component that has a folder of its own, beside its template. */
const CLASS_IN_FOLDER = `<?php

return new class
{
    public function save(string $by): string
    {
        $count = 3;

        return "$by counted $count";
    }
};
`

/**
 * Serves components the way each library runs them.
 * `/copy` does what Livewire 4 does (\`CacheManager\` and \`SingleFileParser\` of 4.1): it cuts the first PHP out of the file, writes it below storage/ under a hash of the component's place, and runs that copy. `/itself` runs the component's own file, as Volt does.
 */
const ROUTER = `<?php
function copyOf(string $component, string $class): string {
    $portion = trim(preg_match('/<\\?php\\s*.*?\\s*\\?>/s', $class, $found) ? $found[0] : $class);
    $portion = str_ends_with($portion, '?>') ? substr($portion, 0, -2) : $portion;
    if (! str_contains($portion, 'return new')) $portion = preg_replace('/\\bnew\\b/', 'return new', $portion, 1);
    $portion = preg_replace('/}(\\s*)$/', '};$1', $portion);
    $portion = substr_replace($portion, "\\n\\n    protected function view() { return 1; }\\n}", strrpos($portion, '}'), 1);
    $folder = __DIR__.'/storage/framework/views/livewire/classes';
    @mkdir($folder, 0777, true);
    $copy = $folder.'/'.substr(md5(substr($component, strlen(__DIR__))), 0, 8).'.php';
    file_put_contents($copy, $portion);
    return $copy;
}
$component = __DIR__.$_GET['component'];
if ($_SERVER['PATH_INFO'] === '/itself') {
    $class = (static function () use ($component) {
        ob_start();
        try { return require $component; } finally { ob_end_clean(); }
    })();
} else {
    $file = is_dir($component) ? $component.'/counter.php' : $component;
    $class = require copyOf($component, file_get_contents($file));
}
echo $class->save('Ada');
`

/** Where a component stands in the application. */
const askFor = (how: 'copy' | 'itself', component: string): string =>
  `/${how}?component=${encodeURIComponent(component)}`

// Value: protects=a learner who asks what a press does in a Livewire application sees the pause in the component they wrote, on the line they were told, also when Livewire writes its copy in that very request; fails_when=nothing pauses, the pause shows the copy below storage/, or it stands on another line; no_claim=another version of Livewire that names its copies in another way.
test('a stop in a component of Livewire 4 pauses in the file somebody wrote, not in the copy that runs', async (context) => {
  // Arrange
  const here = await phpWithXdebug()
  if ('skip' in here) return context.skip(here.skip)
  const component = '/resources/views/pages/⚡order.blade.php'
  const { server, dap, ask, pausedAt, goOn } = await servePhp(context, {
    php: here.installation,
    files: { 'router.php': ROUTER, [component.slice(1)]: ONE_FILE },
    stop: { file: component.slice(1), line: 12 },
  })

  // Act
  const answer = ask(askFor('copy', component), { method: 'POST' })
  const place = await pausedAt(1)
  const values = await valuesAt(server.paused!.reader, ['$written', '$by'])
  await goOn()

  // Assert
  assert.equal(place, '⚡order.blade.php:12')
  assert.deepEqual(values, ['$written = 3', "$by = 'Ada'"])
  assert.deepEqual(await answer, { status: 200, text: 'Ada saved 3' })
  assert.deepEqual(
    dap
      .bodiesOf<DebugProtocol.BreakpointEvent['body']>('breakpoint')
      .filter(({ breakpoint }) => !breakpoint.verified),
    [],
  )
})

// Value: protects=the same for a component that has a folder of its own; fails_when=its class file is taken for one that PHP runs itself; no_claim=nothing more.
test('a stop in the class of a component with a folder of its own pauses there', async (context) => {
  // Arrange
  const here = await phpWithXdebug()
  if ('skip' in here) return context.skip(here.skip)
  const folder = '/resources/views/components/⚡counter'
  const { ask, pausedAt, goOn } = await servePhp(context, {
    php: here.installation,
    files: {
      'router.php': ROUTER,
      [`${folder.slice(1)}/counter.php`]: CLASS_IN_FOLDER,
      [`${folder.slice(1)}/counter.blade.php`]: '<b>{{ $count }}</b>\n',
    },
    stop: { file: `${folder.slice(1)}/counter.php`, line: 9 },
  })

  // Act
  const answer = ask(askFor('copy', folder), { method: 'POST' })
  const place = await pausedAt(1)
  await goOn()

  // Assert
  assert.equal(place, 'counter.php:9')
  assert.deepEqual(await answer, { status: 200, text: 'Ada counted 3' })
})

// Value: protects=a stop in a component of Volt, which runs the file somebody wrote; fails_when=it waits at a copy that nobody makes; no_claim=the functions of Volt's other style.
test('a stop in a component that runs from its own file pauses there', async (context) => {
  // Arrange
  const here = await phpWithXdebug()
  if ('skip' in here) return context.skip(here.skip)
  const component = '/resources/views/livewire/order.blade.php'
  const { ask, pausedAt, goOn } = await servePhp(context, {
    php: here.installation,
    files: {
      'router.php': ROUTER,
      [component.slice(1)]: ONE_FILE.replace('new class', 'return new class'),
    },
    stop: { file: component.slice(1), line: 12 },
  })

  // Act
  const answer = ask(askFor('itself', component), { method: 'POST' })
  const place = await pausedAt(1)
  await goOn()

  // Assert
  assert.equal(place, 'order.blade.php:12')
  assert.deepEqual(await answer, { status: 200, text: 'Ada saved 3' })
})

/** What Livewire writes for a component: its class with `return` before it, methods of its own at the end. */
const copyOfClass = (component: string): string =>
  component
    .slice(component.indexOf('<?php'), component.indexOf('?>'))
    .trim()
    .replace(/\bnew\b/, 'return new')
    .replace(/\}$/, '\n    protected function view() { return 1; }\n};')

/** A project with one component, and what Codebook makes of a line in the copy that runs in its place. */
async function componentWith(
  context: TestContext,
  text: string,
  { path = 'resources/views/pages/order.blade.php', application = '.' } = {},
) {
  const project = await folderWith({ [path]: text })
  context.after(() => project.dispose())
  const copies = new LivewireClassCopies(project.at(application))
  const component = project.at(path)
  return {
    project,
    component,
    /** Where the line runs, relative to the project. */
    placesOf: (line: number) =>
      copies
        .copiesOf(component, line)
        .map(
          (place) => `${relative(project.folder, place.path)}:${place.line}`,
        ),
    /** The place Codebook shows for a line of the copy once that holds this text. */
    async shownFor(copy: string, line: number) {
      const [place] = copies.copiesOf(component, 1000)
      mkdirSync(dirname(place!.path), { recursive: true })
      writeFileSync(place!.path, copy)
      const shown = copies.sourceOf({ path: place!.path, line })
      return shown.path === component ? shown.line : 'the copy itself'
    },
  }
}

// Value: protects=nobody is shown a line that did not run: a place in a copy is given as the component's only while the copy holds the component's class; fails_when=a copy of an older text is taken for the component, whichever part of it changed; no_claim=lines that Livewire wrote itself, below the class's last brace.
test('a copy that holds other code than the component is left as what it is', async (context) => {
  // Arrange
  const { shownFor } = await componentWith(context, ONE_FILE)
  const copy = copyOfClass(ONE_FILE)

  // Act
  const ofClass = await shownFor(copy, 11)
  const olderAbove = await shownFor(copy.replace("'tea'", "'coffee'"), 11)
  const olderBelow = await shownFor(copy.replace('by saved', 'by kept'), 11)
  const returnsLess = await shownFor(copy.replace('return "', '"'), 11)
  const addedByLivewire = await shownFor(copy, 16)

  // Assert
  assert.equal(ofClass, 12)
  assert.equal(olderAbove, 'the copy itself')
  assert.equal(olderBelow, 'the copy itself')
  assert.equal(returnsLess, 'the copy itself')
  assert.equal(addedByLivewire, 'the copy itself')
})

// Value: protects=nobody is shown a line that did not run, also when a method makes an object; fails_when=a copy that returns the object where the component today only makes it counts as the component; no_claim=nothing more.
test('a copy that returns an object which the component only makes is other code', async (context) => {
  // Arrange: a component that returns its class itself gets no `return` from Livewire.
  const component = ONE_FILE.replace('new class', 'return new class').replace(
    '        return "',
    '        new Audit($by);\n        return "',
  )
  const { shownFor } = await componentWith(context, component)
  const copy = copyOfClass(component).replace('return return', 'return')
  const commented = ONE_FILE.replace(
    'new class',
    '// Not a new one.\nnew class',
  )
  const withComment = await componentWith(context, commented)

  // Act
  const same = await shownFor(copy, 11)
  const older = await shownFor(
    copy.replace('new Audit', 'return new Audit'),
    11,
  )
  const behindComment = await withComment.shownFor(
    copyOfClass(ONE_FILE).replace(
      'return new class',
      '// Not a new one.\nreturn new class',
    ),
    12,
  )

  const inCapitals = component.replace('return new class', 'return NEW class')
  const olderInCapitals = await (
    await componentWith(context, inCapitals)
  ).shownFor(
    copy
      .replace('return new class', 'return NEW class')
      .replace('new Audit', 'return new Audit'),
    11,
  )

  // Assert
  assert.equal(same, 12)
  assert.equal(older, 'the copy itself')
  assert.equal(olderInCapitals, 'the copy itself')
  assert.equal(behindComment, 13)
})

// Value: protects=a stop pauses in a component whose comments speak of something new, and nobody is shown a helper that runs otherwise than it is written; fails_when=the `return ` that Livewire 4.0 writes into such a comment makes the copy another code, or the one it writes into a helper above the class does not; no_claim=a component whose class Livewire itself cannot find.
test('a copy is the component’s own where Livewire’s return changes nothing that runs', async (context) => {
  // Arrange: in 4.0 the first `new` counts also in a comment; in every release it counts in a helper.
  const commented = ONE_FILE.replace(
    'new class',
    '/* A new one. */ return new class',
  )
  const withAttribute = ONE_FILE.replace(
    'new class',
    "new #[Layout('shop', ['a' => 1])] #[Title('Tea')]\nfinal class",
  )
  const withHelper = ONE_FILE.replace(
    'new class',
    'function audit() { new Audit(); } return new class',
  )
  const withAddress = ONE_FILE.replace(
    'new class',
    "$url = 'https://shop.test/new'; return new class",
  )
  const shownFor = async (
    component: string,
    copy: string,
  ): Promise<string | number> =>
    (await componentWith(context, component)).shownFor(copy, 11)
  // It writes `return ` before the first `new`, wherever that stands.
  const asIn40 = copyOfClass(commented)
  const asIn44 = asIn40.replace('A return new one', 'A new one')

  // Act
  const shown = {
    commentAsIn40: await shownFor(commented, asIn40),
    commentAsIn44: await shownFor(commented, asIn44),
    attributes: await shownFor(withAttribute, copyOfClass(withAttribute)),
    helper: await shownFor(withHelper, copyOfClass(withHelper)),
    address: await shownFor(withAddress, copyOfClass(withAddress)),
  }

  // Assert
  assert.deepEqual(shown, {
    commentAsIn40: 12,
    commentAsIn44: 12,
    attributes: 12,
    helper: 'the copy itself',
    address: 'the copy itself',
  })
})

// Value: protects=a component pauses however its file is written down, and in an application that lies in a folder of the repository; fails_when=a byte order mark, a blank before the tag, other line ends or the folder around the application take the stop away; no_claim=a folder of views that only the application's code names.
test('a component is known by its class, whatever stands around it', async (context) => {
  // Arrange
  const marked = `\uFEFF  ${ONE_FILE.slice(ONE_FILE.indexOf('<?php'))}`
  const ofWindows = ONE_FILE.replaceAll('\n', '\r\n')
  // Two units of JavaScript's strings, before the class.
  const withEmoji = ONE_FILE.replace('<?php\n', '<?php // 🛒\n')
  const inFolder = {
    path: 'site/resources/views/pages/order.blade.php',
    application: 'site',
  }
  // `/resources/views/pages/order.blade.php`, as Livewire hashes it.
  const copyName = 'storage/framework/views/livewire/classes/259942c1.php'

  // Act
  const lines = [
    await (
      await componentWith(context, marked)
    ).shownFor(copyOfClass(marked), 11),
    await (
      await componentWith(context, ofWindows)
    ).shownFor(copyOfClass(ofWindows), 11),
    await (
      await componentWith(context, withEmoji)
    ).shownFor(copyOfClass(withEmoji), 11),
  ]
  const nested = await componentWith(context, ONE_FILE, inFolder)

  // Assert
  assert.deepEqual(lines, [11, 12, 12])
  assert.deepEqual(nested.placesOf(12), [`site/${copyName}:11`])
  assert.deepEqual(nested.placesOf(1), [])
})

// Value: protects=a component of an application whose settings move the compiled views pauses too; fails_when=only Laravel's own folder is looked at; no_claim=which settings file is in force.
test('a copy is looked for in every folder that a setting names for compiled views', async (context) => {
  // Arrange
  const { component } = await componentWith(context, ONE_FILE)
  const settings = [
    { name: 'APP_NAME', value: '/not/views' },
    { name: 'VIEW_COMPILED_PATH', value: '/tmp/views' },
    { name: 'VIEW_COMPILED_PATH', value: 'views' },
  ]
  const root = component.slice(0, component.indexOf('/resources/'))

  // Act
  const folders = new LivewireClassCopies(root, compiledViewFolders(settings))
    .copiesOf(component, 12)
    .map(({ path }) => dirname(path))

  // Assert
  assert.deepEqual(folders, [
    `${root}/storage/framework/views/livewire/classes`,
    '/tmp/views/livewire/classes',
  ])
})

// Value: protects=a class of the application that only stands beside a template of another name is no component; fails_when=its breakpoint is doubled; no_claim=nothing more.
test('a class beside a template is a component only in a folder of its name', async (context) => {
  // Arrange
  const project = await folderWith({
    'resources/views/mail/order.php': CLASS_IN_FOLDER,
    'resources/views/mail/order.blade.php': '<p></p>\n',
    'resources/views/⚡order/order.php': CLASS_IN_FOLDER,
    'resources/views/⚡order/order.blade.php': '<p></p>\n',
  })
  context.after(() => project.dispose())
  const copies = new LivewireClassCopies(project.folder)

  // Act
  const counts = ['mail', '⚡order'].map(
    (folder) =>
      copies.copiesOf(project.at(`resources/views/${folder}/order.php`), 5)
        .length,
  )

  // Assert
  assert.deepEqual(counts, [0, 1])
})
