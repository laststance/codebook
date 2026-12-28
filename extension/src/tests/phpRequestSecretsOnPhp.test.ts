import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

import type { PhpHitVerdict } from '../laravelRunTypes'
import { sha256 } from '../runtimeSupport/utils/sha256'
import { readPhpStop } from '../utils/readPhpStop'

import { phpMaskOf } from './utils/phpMaskOf'
import { phpWithXdebug } from './utils/phpOnThisMachine'
import { valuesAt } from './utils/phpReadings'
import { servePhp } from './utils/phpWebServerUnderXdebug'

/** What the learner's page sends as secrets, each put together here, so no line of this file looks like one. */
const FORM_TOKEN = ['mark', 'of', 'the', 'form'].join('.')
const TYPED = ['tea', 'on', 'the', 'porch'].join('_')
const BEARER = ['reader', 'of', 'orders'].join('.')
const API_KEY = ['door', 'of', 'the', 'house'].join('_')
/** Laravel's page sends the token of its session encrypted, in Base64, as a cookie's text stands in an address. */
const SEALED = `${['sealed', 'in', 'the', 'hall'].join('/')}==`
const INVITED = ['guest', 'of', 'the', 'evening'].join('.')
const SENT = [FORM_TOKEN, TYPED, BEARER, API_KEY, SEALED, INVITED]

/** A controller that hands what a request brings on under names that say nothing. Its stop is line 10. */
const ORDER = `<?php
final class Order {
    public function store(array $form, array $server): string {
        $sent = $form['_token'];
        $typed = $form['user']['current_password'];
        $words = [$form['title'], substr($server['HTTP_AUTHORIZATION'], 7), $server['HTTP_X_API_KEY'], $_GET['invite_token']];
        $sealed = urldecode($server['HTTP_X_XSRF_TOKEN']);
        $body = file_get_contents('php://input');
        $problem = new RuntimeException("Nobody is called {$typed}, asked {$words[1]}");
        return "saved {$form['title']}";
    }
}
`

/** The controller of a page whose session Laravel keeps in its container: files with the classes and the protected members of the framework, whose methods must stay unused. Its stop is line 5. */
const SESSION = {
  'router.php': `<?php
require __DIR__.'/Container.php';
require __DIR__.'/Session.php';
require __DIR__.'/Page.php';
Illuminate\\Container\\Container::start(['config' => new stdClass, 'session' => new Illuminate\\Session\\SessionManager(['file' => new Illuminate\\Session\\Store($_GET['of'])])]);
echo (new Page)->show($_GET['of'], $_GET['title']);
`,
  'Container.php': `<?php
namespace Illuminate\\Container;
class Container implements \\ArrayAccess {
    protected static $instance;
    protected $instances = [];
    public static function start(array $instances): void { static::$instance = new static; static::$instance->instances = $instances; }
    public static function getInstance() { return static::$instance ??= self::asked(); }
    public function make($name) { return self::asked(); }
    public function __get($name) { return self::asked(); }
    public function offsetExists(mixed $name): bool { return self::asked(); }
    public function offsetGet(mixed $name): mixed { return self::asked(); }
    public function offsetSet(mixed $name, mixed $value): void { self::asked(); }
    public function offsetUnset(mixed $name): void { self::asked(); }
    public static function asked() { \\file_put_contents(__DIR__.'/asked.txt', (new \\Exception)->getTraceAsString(), \\FILE_APPEND); return false; }
}
`,
  'Session.php': `<?php
namespace Illuminate\\Session;
use Illuminate\\Container\\Container;
class SessionManager {
    protected $drivers = [];
    public function __construct(array $drivers) { $this->drivers = $drivers; }
    public function __call($method, $parameters) { return Container::asked(); }
}
class Store {
    protected $id;
    protected $attributes = [];
    public function __construct(string $of) { $this->id = "number.of.$of"; $this->attributes = ['_token' => "token.of.$of", 'shown' => 'tea at noon']; }
    public function __get($name) { return Container::asked(); }
    public function token() { return Container::asked(); }
}
`,
  'Page.php': `<?php
final class Page {
    public function show(string $of, string $title): string {
        [$csrf, $number, $field] = ["token.of.$of", "number.of.$of", "<input value=\\"token.of.$of\\">"];
        return "$title for $of";
    }
}
`,
}

const FORM = 'application/x-www-form-urlencoded'
const JSON_BODY = 'application/json'

/** The page's request in each form in which a program gets its members, and how its controller reads them. */
const BODIES = [
  {
    kind: 'a form',
    method: 'POST',
    type: FORM,
    reading: '$form = $_POST;',
    body: new URLSearchParams([
      ['title', 'a quiet evening'],
      ['user[current_password]', TYPED],
      ['_token', FORM_TOKEN],
      // Too short to be hidden wherever it stands.
      ['password', 'tea'],
    ]).toString(),
    shownBody:
      "'title=a+quiet+evening&user%5Bcurrent_password%5D=[masked]&_token=[masked]&password=[masked]'",
  },
  {
    kind: 'a form that replaces an entry',
    method: 'PUT',
    type: `${FORM}; charset=UTF-8`,
    reading: "parse_str(file_get_contents('php://input'), $form);",
    body: new URLSearchParams([
      ['title', 'a quiet evening'],
      ['user[current_password]', TYPED],
      ['_token', FORM_TOKEN],
      // Too short to be hidden wherever it stands.
      ['password', 'tea'],
    ]).toString(),
    shownBody:
      "'title=a+quiet+evening&user%5Bcurrent_password%5D=[masked]&_token=[masked]&password=[masked]'",
  },
  {
    kind: 'JSON',
    method: 'POST',
    type: JSON_BODY,
    reading: "$form = json_decode(file_get_contents('php://input'), true);",
    body: JSON.stringify({
      title: 'a quiet evening',
      user: { current_password: TYPED },
      _token: FORM_TOKEN,
      password: 'tea',
    }),
    shownBody: `'{"title":"a quiet evening","user":{"current_password":[masked]},"_token":[masked],"password":[masked]}'`,
  },
] as const

// Value: protects=the learner's password, the page's token and an API's credential on the screen, in the chat and in a saved replay, under whatever name the program gives them, in an exception's message and in the text of the body, while the ordinary words of the request stay readable; fails_when=one of them is hidden by its own name alone, so a copy of it shows, or the whole body goes; no_claim=a value that the program changed, as by a hash.
for (const { kind, method, type, reading, body, shownBody } of BODIES)
  test(`the secrets of ${kind} are hidden under any name, live and in the recording`, async (context) => {
    // Arrange
    const here = await phpWithXdebug()
    if ('skip' in here) return context.skip(here.skip)
    const { server, at, ask, pausedAt, goOn } = await servePhp(context, {
      php: here.installation,
      files: {
        'router.php': `<?php\nrequire __DIR__.'/Order.php';\n${reading}\necho (new Order)->store($form, $_SERVER);\n`,
        'Order.php': ORDER,
      },
      stop: { file: 'Order.php', line: 10 },
    })

    // Act
    const answer = ask(`/orders?invite_token=${INVITED}`, {
      method,
      body,
      headers: {
        'content-type': type,
        authorization: `Bearer ${BEARER}`,
        'x-api-key': API_KEY,
        'x-xsrf-token': encodeURIComponent(SEALED),
      },
    })
    await pausedAt(1)
    const values = await valuesAt(server.paused!.reader, [
      '$sent',
      '$typed',
      '$words[0]',
      '$words[1]',
      '$words[2]',
      '$words[3]',
      '$sealed',
      '$body',
    ])
    const recorded = await readPhpStop({
      paused: server.paused!,
      stop: { citedPath: 'Order.php', hash: sha256(ORDER), inspections: [] },
      sourceText: ORDER,
      workspaceRoot: at('.'),
      // Whoever reads the stop has hidden the values already.
      mask: phpMaskOf(),
      records: true,
    })
    await goOn()

    // Assert
    assert.deepEqual(values, [
      "$sent = '[masked]'",
      "$typed = '[masked]'",
      "$words[0] = 'a quiet evening'",
      "$words[1] = '[masked]'",
      "$words[2] = '[masked]'",
      "$words[3] = '[masked]'",
      "$sealed = '[masked]'",
      `$body = ${shownBody}`,
    ])
    const text = JSON.stringify(recorded)
    assert.match(text, /Nobody is called \[masked\], asked \[masked\]/)
    assert.deepEqual(
      SENT.filter((secret) => text.includes(secret)),
      [],
    )
    // The program got its request whole.
    assert.deepEqual(await answer, {
      status: 200,
      text: 'saved a quiet evening',
    })
  })

// Value: protects=the password of an HTTP login, of several words, under the name the program gives it, and the numbers beside a short credential; fails_when=the first word is taken for the way of signing in, so `$candidate` shows it, or `Bearer 1` hides each 1 of a date; no_claim=a login that the application checks itself.
test('a password of several words is hidden whole in a real PHP, and a short credential blanks no date', async (context) => {
  // Arrange
  const here = await phpWithXdebug()
  if ('skip' in here) return context.skip(here.skip)
  const typed = ['winter', 'password'].join(' ')
  const { server, ask, pausedAt, goOn } = await servePhp(context, {
    php: here.installation,
    files: {
      'router.php': `<?php
$candidate = $_SERVER['PHP_AUTH_PW'] ?? 'nobody signed in';
$day = '2026-12-18';
echo $day;
`,
    },
    stop: { file: 'router.php', line: 4 },
  })

  // Act
  const answer = ask('/', {
    headers: {
      authorization: `Basic ${Buffer.from(`guest:${typed}`).toString('base64')}`,
      'proxy-authorization': 'Bearer 1',
    },
  })
  await pausedAt(1)
  const values = await valuesAt(server.paused!.reader, ['$candidate', '$day'])
  await goOn()

  // Assert
  assert.deepEqual(values, ["$candidate = '[masked]'", "$day = '2026-12-18'"])
  assert.equal((await answer).text, '2026-12-18')
})

// Value: protects=the program reads its request as it does without Codebook, though Codebook read the body before it; fails_when=the body is used up, or a warning or an error of Codebook's own reading is left for the program to find; no_claim=how long a large body takes.
test('a program finds no trace of Codebook reading the body', async (context) => {
  // Arrange
  const here = await phpWithXdebug()
  if ('skip' in here) return context.skip(here.skip)
  const { ask, output } = await servePhp(context, {
    php: here.installation,
    files: {
      'router.php': `<?php
$found = [error_get_last(), json_last_error(), strlen(file_get_contents('php://input')), strlen(stream_get_contents(fopen('php://input', 'r')))];
echo json_encode($found);
`,
    },
    stop: { file: 'router.php', line: 3 },
    settings: ['max_input_vars=3'],
    judgeHit: async () => ({ action: 'pass', reason: 'before-operation' }),
  })

  // Act
  const answers = [
    // PHP warns of more members than it takes.
    await ask('/', {
      method: 'PUT',
      headers: { 'content-type': FORM },
      body: 'a=1&b=2&c=3&d=4&e=5',
    }),
    await ask('/', {
      method: 'POST',
      headers: { 'content-type': JSON_BODY },
      body: '{"title": "cut o',
    }),
  ]

  // Assert
  assert.deepEqual(
    answers.map(({ text }) => text),
    ['[null,0,19,19]', '[null,0,16,16]'],
  )
  assert.doesNotMatch(output(), /Warning|Deprecated|Notice/)
})

// Value: protects=the token of the learner's session, which PHP makes itself and no request names: `$csrf = csrf_token()`; fails_when=it shows under a plain name, or Codebook gets it by calling the framework, which would start what the program did not; no_claim=a session that Laravel keeps elsewhere, or that the program starts after the stop.
test('the token and the number of Laravel’s session are hidden under any name, and nothing of Laravel is called', async (context) => {
  // Arrange
  const here = await phpWithXdebug()
  if ('skip' in here) return context.skip(here.skip)
  const { server, at, ask, pausedAt, goOn } = await servePhp(context, {
    php: here.installation,
    files: { ...SESSION, 'asked.txt': '' },
    stop: { file: 'Page.php', line: 5 },
  })

  // Act
  const answer = ask('/form?of=visitor&title=tea%20at%20noon')
  await pausedAt(1)
  const values = await valuesAt(server.paused!.reader, [
    '$csrf',
    '$number',
    '$field',
    '$title',
  ])
  await goOn()

  // Assert
  assert.deepEqual(values, [
    "$csrf = '[masked]'",
    "$number = '[masked]'",
    '$field = \'<input value="[masked]">\'',
    "$title = 'tea at noon'",
  ])
  assert.equal((await answer).text, 'tea at noon for visitor')
  assert.equal(readFileSync(at('asked.txt'), 'utf8'), '')
})

// Value: protects=a poll before the press that runs the declared line in a loop: it is one earlier request to the learner, and it is answered as quickly as without a stop; fails_when=PHP stands at every round, so one request reads as four thousand; no_claim=a request that is paused in the loop.
test('a request that runs the stop’s line in a loop before the press is one request', async (context) => {
  // Arrange
  const here = await phpWithXdebug()
  if ('skip' in here) return context.skip(here.skip)
  const earlier: PhpHitVerdict = { action: 'pass', reason: 'before-operation' }
  const { server, judged, ask } = await servePhp(context, {
    php: here.installation,
    files: {
      'router.php': `<?php
$sum = 0;
foreach (range(1, 4000) as $number) {
    $sum += $number; $last = $number;
}
echo $sum;
`,
    },
    stop: { file: 'router.php', line: 4 },
    judgeHit: async () => earlier,
  })

  // Act
  const answers = [await ask('/poll'), await ask('/poll')]

  // Assert
  assert.deepEqual(
    answers.map(({ text }) => text),
    ['8002000', '8002000'],
  )
  assert.equal(judged.length, 2)
  assert.deepEqual(server.passedHits(0), { 'before-operation': 2 })
})
