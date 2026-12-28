import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { test } from 'node:test'

import { waitUntil } from '../runtimeSupport/utils/waitUntil'

import { consoleOf } from './utils/dapClientOf'
import { phpWithXdebug } from './utils/phpOnThisMachine'
import { valuesAt } from './utils/phpReadings'
import { servePhp } from './utils/phpWebServerUnderXdebug'

/** An application of the learner's: a poll, a save that writes a file, and what it sees of a request. */
const APPLICATION = {
  'router.php': `<?php
require_once __DIR__.'/helpers.php';
require_once __DIR__.'/Seen.php';
if ($_SERVER['REQUEST_URI'] === '/poll') {
    echo 'nothing new';
    return;
}
if ($_SERVER['REQUEST_URI'] === '/seen') {
    echo json_encode((new Seen)->all());
    return;
}
require_once __DIR__.'/Order.php';
echo (new Order)->store($_COOKIE['session'] ?? 'nobody');
`,
  // A function as every framework has some: its line 7 holds no code, and line 7 of Order.php is the stop.
  'helpers.php': `<?php




function greeting(): string {
    // Said at the door.
    return 'hello';
}
`,
  'Seen.php': `<?php
final class Seen {
    public function all(): array {
        error_log('the request brought '.json_encode(getallheaders()));
        return [
            'inServer' => isset($_SERVER['HTTP_X_CODEBOOK_REQUEST']),
            'included' => array_map(basename(...), get_included_files()),
            'handlers' => [set_error_handler(null), ob_get_level()],
            'settings' => ini_get('auto_prepend_file'),
        ];
    }
}
`,
  'Order.php': `<?php
final class Order {
    public function store(string $session): string {
        $title = 'tea on the porch';
        // The line below is the declared stop; it holds two statements.

        $written = strlen($title); $isKnown = $session !== 'nobody';
        file_put_contents(__DIR__.'/order.txt', $title);
        return "saved $written";
    }
}
`,
}
const STORE = { file: 'Order.php', line: 7 }
/** As long as a session's: Xdebug cuts an answer at 1,024 bytes when nobody asks for more. */
const COOKIE_VALUE = `${'eyJpdiI6InZhbHVlIG9m'.repeat(60)}=`

// Value: protects=the learner's first press pauses on the line they were told, in a file that PHP loads for the first time after it served others, as a page does; fails_when=the pause is on a later line or missing, which OPcache causes when it is on: Xdebug then takes the lines of a function from another file for lines of this one, or the line's second statement pauses again; no_claim=another version of Xdebug.
test('the first request that loads a file pauses on the declared line, once', async (context) => {
  // Arrange
  const here = await phpWithXdebug()
  if ('skip' in here) return context.skip(here.skip)
  const { server, dap, ask, pausedAt, goOn } = await servePhp(context, {
    php: here.installation,
    files: APPLICATION,
    stop: STORE,
    // OPcache, were it on, would leave out files as young as these.
    settings: ['opcache.file_update_protection=0'],
  })
  for (const path of ['/poll', '/seen', '/poll', '/seen', '/poll'])
    await ask(path)

  const sent = `session=${encodeURIComponent(COOKIE_VALUE)}; theme=dark`

  // Act
  const answer = ask('/orders', { method: 'POST', headers: { cookie: sent } })
  const place = await pausedAt(1)
  const values = await valuesAt(server.paused!.reader, ['$title', '$session'])
  await goOn()

  // Assert
  assert.equal(place, 'Order.php:7')
  assert.deepEqual(values, [
    "$title = 'tea on the porch'",
    '$session = [masked]',
  ])
  assert.deepEqual(await answer, { status: 200, text: 'saved 16' })
  assert.equal(dap.bodiesOf('stopped').length, 1)
  assert.deepEqual(consoleOf(dap), [])
})

// Value: protects=the application runs as without Codebook: it finds no header, no file and no handler of Codebook's, and what PHP itself keeps of the header and of the cookies reaches the learner hidden; fails_when=one of them shows, in the answer or in PHP's log; no_claim=an application that reads its own memory.
test('the application sees nothing of Codebook, and its log shows no secret of the request', async (context) => {
  // Arrange
  const here = await phpWithXdebug()
  if ('skip' in here) return context.skip(here.skip)
  const { ask, output } = await servePhp(context, {
    php: here.installation,
    files: APPLICATION,
    stop: STORE,
    // Laravel Herd has a file of its own that runs first.
    settings: ['auto_prepend_file=', 'output_buffering=0'],
  })
  const sent = `session=${encodeURIComponent(COOKIE_VALUE)}; filter[tag]=a-tag-of-twenty-chars`

  // Act
  const { text } = await ask('/seen', { headers: { cookie: sent } })
  const shown = await waitUntil(
    () => /the request brought (.*)/.exec(output())?.[1],
    'the line of the log',
  )

  // Assert
  assert.deepEqual(JSON.parse(text), {
    inServer: false,
    included: ['router.php', 'helpers.php', 'Seen.php'],
    handlers: [null, 0],
    settings: '',
  })
  assert.match(shown, /X-Codebook-Request":"\[masked\]"/i)
  // The whole header, so nothing of either cookie stands beside the mark.
  const [, cookies] = /"cookie":"([^"]*)"/i.exec(shown) ?? []
  assert.equal(cookies, 'session=[masked]; filter[tag]=[masked]')
})

// Value: protects=while the learner reads at a stop the page goes on: other requests are answered, and none of them pauses; fails_when=a request without the page's mark waits for the pause, or runs over the stop's line and pauses; no_claim=one sent in the same moment as the paused one, whose worker can have taken it already, and more requests at once than workers.
test('requests that come later are answered while one stands at its stop', async (context) => {
  // Arrange
  const here = await phpWithXdebug()
  if ('skip' in here) return context.skip(here.skip)
  const { dap, judged, ask, pausedAt, goOn } = await servePhp(context, {
    php: here.installation,
    files: APPLICATION,
    stop: STORE,
  })
  const press = ask('/orders', { method: 'POST' })
  await pausedAt(1)

  // Act
  const others = await Promise.all([
    ask('/poll', { isOwn: false }),
    ask('/orders', { method: 'POST', isOwn: false }),
  ])

  // Assert
  assert.deepEqual(
    others.map(({ text }) => text),
    ['nothing new', 'saved 16'],
  )
  assert.equal(judged.length, 1)
  assert.equal(dap.bodiesOf('stopped').length, 1)
  await goOn()
  assert.equal((await press).text, 'saved 16')
})

// Value: protects=a command that the application starts during the learner's request runs to its end without a pause, though it runs the stop's line; fails_when=it waits for the debugger, or takes the stop; no_claim=a queue worker, which the run does not start.
test('a command that the application starts runs over the stop', async (context) => {
  // Arrange
  const here = await phpWithXdebug()
  if ('skip' in here) return context.skip(here.skip)
  const { dap, ask, judged } = await servePhp(context, {
    php: here.installation,
    files: {
      ...APPLICATION,
      'router.php': `<?php echo shell_exec(escapeshellarg(PHP_BINARY).' '.escapeshellarg(__DIR__.'/command.php'));`,
      'command.php': `<?php require __DIR__.'/Order.php'; echo PHP_SAPI, ': ', (new Order)->store('a command');`,
    },
    stop: STORE,
  })

  // Act
  const { text } = await ask('/report')

  // Assert
  assert.equal(text, 'cli: saved 16')
  assert.deepEqual(judged, [])
  assert.deepEqual(dap.bodiesOf('stopped'), [])
})

// Value: protects=Stop at a pause leaves the learner's data as it was: the statement behind the stop never runs, and no worker keeps the port; fails_when=the file is written, or something still answers; no_claim=what the request wrote before the stop.
test('Stop at a pause writes nothing more and frees the port', async (context) => {
  // Arrange
  const here = await phpWithXdebug()
  if ('skip' in here) return context.skip(here.skip)
  const { server, dap, outcomes, ask, at, accepts, pausedAt } = await servePhp(
    context,
    { php: here.installation, files: APPLICATION, stop: STORE },
  )
  const press = ask('/orders', { method: 'POST' }).catch(() => 'cut off')
  await pausedAt(1)

  // Act
  await dap.request('terminate')
  await waitUntil(() => outcomes.length > 0, 'the end')

  // Assert
  assert.equal(await press, 'cut off')
  assert.deepEqual(
    outcomes.map(({ kind }) => kind),
    ['stopped'],
  )
  assert.equal(existsSync(at('order.txt')), false)
  assert.equal(server.isTreeGone(), true)
  assert.equal(await accepts(), false)
})

// Value: protects=PHP's first process that is killed takes its four workers along, also the one at the stop: they would keep the port and serve on without the run; fails_when=a worker answers, or the paused request goes on and writes; no_claim=who killed it.
test('a web server whose first process is killed leaves no worker and writes nothing more', async (context) => {
  // Arrange
  const here = await phpWithXdebug()
  if ('skip' in here) return context.skip(here.skip)
  const { server, outcomes, ask, at, accepts, pausedAt } = await servePhp(
    context,
    { php: here.installation, files: APPLICATION, stop: STORE },
  )
  const press = ask('/orders', { method: 'POST' }).catch(() => 'cut off')
  await pausedAt(1)

  // Act
  process.kill(server.pid!, 'SIGKILL')
  await waitUntil(() => outcomes.length > 0, 'the end')

  // Assert
  assert.equal(await press, 'cut off')
  assert.deepEqual(outcomes, [{ kind: 'ended', exitCode: 137 }])
  assert.equal(existsSync(at('order.txt')), false)
  assert.equal(await accepts(), false)
})
