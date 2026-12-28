import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

import { PHP_READ_MAX_BYTES } from '../constants'
import type { PhpEvaluator, ShownPhpVariable } from '../phpDebugTypes'
import { PHP_READER_PATH } from '../phpReaderPath'
import type { PhpPathStep, PhpReadRequest, PhpValue } from '../phpReaderSchemas'
import { PhpValueReader } from '../phpValueReader'
import { askPhpReader } from '../utils/askPhpReader'

import {
  atPhpStop,
  COUNTS_CALL_TWICE,
  PHP_8_2,
  PHP_8_4,
  skipBelow,
} from './utils/phpAtStop'
import { phpMaskOf } from './utils/phpMaskOf'
import { framesOf, rowsBelow, rowsOf, valueAt } from './utils/phpReadings'

const mask = phpMaskOf()

/** How many values an answer holds, itself counted. */
const countOf = (value: PhpValue): number =>
  ('members' in value ? (value.members ?? []) : []).reduce(
    (sum, member) => sum + countOf(member.value),
    1,
  )

/** The text the reader gives as the one before a page that begins at an element. */
async function textBefore(
  evaluator: PhpEvaluator,
  list: string,
  offset: number,
): Promise<string | undefined> {
  const { value } = await askPhpReader(
    evaluator,
    valueRequest(stepsTo(list), { depth: 1, offset }),
  )
  const naming = value && 'naming' in value ? value.naming : undefined
  return naming?.before && Buffer.from(naming.before, 'base64').toString()
}

/** Opens everything a learner can open, four levels deep. */
async function openAll(
  variables: readonly ShownPhpVariable[],
  levels = 4,
): Promise<void> {
  for (const { open } of levels > 0 ? variables : [])
    if (open) await openAll(await open(), levels - 1)
}

/** A path as the reader takes it, whatever a declaration allows. */
const stepsTo = (variable: string, ...keys: string[]): PhpPathStep[] =>
  [variable, ...keys].map((name, place) => ({
    kind: place === 0 ? 'variable' : 'key',
    name: Buffer.from(name).toString('base64'),
  }))

/** Asks for one value the way the reader's own callers do. */
const valueRequest = (
  path: PhpPathStep[],
  more: { depth?: number; offset?: number } = {},
): Extract<PhpReadRequest, { kind: 'value' }> => ({
  kind: 'value',
  level: 0,
  path,
  depth: 0,
  offset: 0,
  ...more,
})

// Value: protects=the learner's program: looking at a value runs none of its code; fails_when=a property hook, __get, __isset, __debugInfo, an ArrayAccess or Countable method, the maker of a lazy object, the program's error handler or a destructor runs because of a look; no_claim=code that Xdebug itself runs
test(
  'no code of the program runs when every value of a pause is opened',
  { skip: skipBelow(PHP_8_4) },
  async () => {
    // Arrange
    const program = String.raw`<?php
final class Ran { public static array $what = []; }
function ran(string $what): void { Ran::$what[$what] = (Ran::$what[$what] ?? 0) + 1; }
class Hooked {
    public string $loud { get { ran('virtual hook'); return 'LOUD'; } }
    public $untyped { get { ran('untyped hook'); return 1; } }
    public string $backed = 'b' { get { ran('backed hook'); return $this->backed.'!'; } }
}
final class Magic implements ArrayAccess, Countable, IteratorAggregate, JsonSerializable {
    private array $data = ['tea' => 480];
    public function __get(string $name): mixed { ran('__get'); return 1; }
    public function __isset(string $name): bool { ran('__isset'); return true; }
    public function __debugInfo(): array { ran('__debugInfo'); return []; }
    public function __toString(): string { ran('__toString'); return ''; }
    public function offsetExists(mixed $o): bool { ran('offsetExists'); return true; }
    public function offsetGet(mixed $o): mixed { ran('offsetGet'); return 1; }
    public function offsetSet(mixed $o, mixed $v): void { ran('offsetSet'); }
    public function offsetUnset(mixed $o): void { ran('offsetUnset'); }
    public function count(): int { ran('count'); return 7; }
    public function getIterator(): Iterator { ran('getIterator'); return new ArrayIterator([]); }
    public function jsonSerialize(): mixed { ran('jsonSerialize'); return []; }
}
final class Day extends DateTimeImmutable { public function __debugInfo(): array { ran('Day::__debugInfo'); return []; } }
final class Bag extends ArrayObject { public function __debugInfo(): array { ran('Bag::__debugInfo'); return []; } }
final class Later { public int $a = 1; public function __construct() { ran('lazy object'); } }
final class Gone { public ?Gone $self; public function __destruct() { ran('destructor'); } }
function pause(Hooked $hooked, Magic $magic): void {
    $day = new Day('2026-12-27T00:00:00Z');
    $bag = new Bag(['tea' => 480]);
    $ghost = (new ReflectionClass(Later::class))->newLazyGhost(function (Later $later) { $later->__construct(); });
    $proxy = (new ReflectionClass(Later::class))->newLazyProxy(fn () => new Later());
    // As much garbage as PHP lets pile up before it collects it.
    for ($i = 0; $i < 9_990; $i++) { $gone = new Gone(); $gone->self = $gone; }
    unset($gone);
    set_error_handler(function () { ran('error handler'); return true; });
    $done = true; // @stop
    echo json_encode(Ran::$what);
}
pause(new Hooked(), new Magic());
`

    // Act
    const { read, exitCode, output } = await atPhpStop(
      { 'main.php': program },
      async (evaluator) => {
        const reader = new PhpValueReader(evaluator, { mask })
        for (const level of [0, 1])
          for (const scope of await reader.scopes(level))
            await openAll(await scope.read())
        return [
          await valueAt(reader, '$hooked->loud'),
          await valueAt(reader, '$hooked->untyped'),
          await valueAt(reader, '$hooked->backed'),
          await valueAt(reader, '$magic->tea'),
          await valueAt(reader, "$magic['tea']"),
          await valueAt(reader, '$proxy->a'),
          await valueAt(reader, '$bag'),
          await rowsBelow(reader, '$bag'),
          await rowsBelow(reader, '$day'),
        ]
      },
    )

    // Assert
    const hook =
      'could not be read: a property hook computes it, and Codebook runs no code of the program'
    assert.deepEqual(read, [
      [
        hook,
        hook,
        hook,
        'could not be read: the object has no such property, and its class answers for one by code of the program (__get), which Codebook does not run',
        'could not be read: the step before it is no array',
        'could not be read: the step before it is a lazy object that the program has not initialized',
        'Bag',
        ['storage:ArrayObject:private = array(1)'],
        ["date = '2026-12-27 00:00:00.000000 +00:00'"],
      ],
    ])
    assert.deepEqual([exitCode, output], [0, '[]'])
  },
)

// Value: protects=what a learner reads of a PHP value; fails_when=a property of the class itself and one of its parent class are mixed up, a property without a value is left out or looks like one that has a value, a large number loses its last digits, or a path behind nothing gives something; no_claim=the words for each kind, which shownPhpValue decides
test(
  'values, private properties of two classes and paths read as the program holds them',
  { skip: skipBelow() },
  async () => {
    // Arrange
    const program = `<?php
enum Suit: string { case Hearts = 'H'; }
class Base { private int $unset; private string $note = 'base'; protected int $shared = 1; private array $own = [1]; }
#[AllowDynamicProperties]
final class Line extends Base {
    public string $notSet;
    public $gone = 1;
    private string $note = 'child';
    public function __construct(public readonly int $cents) { $this->{'odd name'} = 'dynamic'; unset($this->gone); }
}
function look() {
    $nothing = null;
    $whole = 2.0;
    $minus = -0.0;
    $bytes = "\\xff";
    $map = ['tea' => 480, 7 => 'seven', PHP_INT_MAX => 'last'];
    $line = new Line(480);
    $suit = Suit::Hearts;
    $file = fopen('php://memory', 'r');
    $made = new class { private int $p = 1; };
    $days = new DatePeriod(new DateTime('2026-01-01'), new DateInterval('P1D'), 2);
    $done = true; // @stop
}
look();
`

    // Act
    const { read } = await atPhpStop(
      { 'main.php': program },
      async (evaluator) => {
        const reader = new PhpValueReader(evaluator, { mask })
        const [locals] = await reader.scopes(0)
        const values = []
        for (const path of [
          '$line->note',
          '$line->own[0]',
          '$line->shared',
          '$line->cents',
          '$line->notSet',
          '$line->notSet->x',
          '$line->gone',
          '$map[7]',
          "$map['7']",
          '$map[9223372036854775807]',
          '$map[8]',
          '$suit->value',
        ])
          values.push(`${path} = ${await valueAt(reader, path)}`)
        const days = await rowsBelow(reader, '$days')
        return {
          locals: rowsOf(await locals!.read()),
          line: await rowsBelow(reader, '$line'),
          map: await rowsBelow(reader, '$map'),
          made: await rowsBelow(reader, '$made'),
          // Some releases of PHP keep the start of a period, some compute it.
          start:
            /^start = (?:DateTime|\[computed by PHP itself, not read\])$/.test(
              days[0]!,
            ),
          values,
        }
      },
    )

    // Assert
    assert.deepEqual(read, [
      {
        locals: [
          '$nothing = null',
          '$whole = 2.0',
          '$minus = -0.0',
          '$bytes = "\\xff"',
          '$map = array(3)',
          '$line = Line',
          '$suit = Suit::Hearts',
          '$file = resource (stream)',
          '$made = class@anonymous',
          '$days = DatePeriod',
        ],
        line: [
          "note:Base:private = 'base'",
          'shared:protected = 1',
          'own:Base:private = array(1)',
          "note:private = 'child'",
          'cents = 480',
          "{'odd name'} = 'dynamic'",
          'notSet = uninitialized',
          'unset:Base:private = uninitialized',
        ],
        map: [
          "['tea'] = 480",
          "[7] = 'seven'",
          "[9223372036854775807] = 'last'",
        ],
        made: ['p:private = 1'],
        start: true,
        values: [
          "$line->note = 'child'",
          '$line->own[0] = 1',
          '$line->shared = 1',
          '$line->cents = 480',
          '$line->notSet = uninitialized',
          '$line->notSet->x = could not be read: the step before it is no object',
          '$line->gone = was not set at this stop',
          "$map[7] = 'seven'",
          "$map['7'] = 'seven'",
          "$map[9223372036854775807] = 'last'",
          '$map[8] = was not set at this stop',
          "$suit->value = 'H'",
        ],
      },
    ])
  },
)

// Value: protects=the learner's program after a look; fails_when=its error handler, its garbage collection, its memory limit or the errors it asks for later are other ones than before the pause, also when the reader failed, or each look leaves something in its memory; no_claim=what PHP keeps once for all looks
test(
  'the program finds its error handler, garbage collection, memory limit and last errors as they were',
  { skip: skipBelow() },
  async () => {
    // Arrange
    const program = `<?php
function handler() { return true; }
set_error_handler('handler');
json_decode('{');
@$missing['a'];
$used = memory_get_usage();
$before = [gc_enabled(), ini_get('memory_limit'), json_last_error(), error_get_last()];
$done = true; // @stop
$after = [gc_enabled(), ini_get('memory_limit'), json_last_error(), error_get_last()];
$grown = memory_get_usage() - $used;
echo set_error_handler(null), ' ', var_export($before === $after, true), ' ', var_export($after[0], true), ' ', $after[1], ' ', $grown < 500_000 ? 'as large' : "$grown larger";
`
    const reader = readFileSync(PHP_READER_PATH, 'utf8')
    const broken = reader.replace(
      'CODEBOOK_QUESTION',
      Buffer.from('no question').toString('base64'),
    )
    const lookAndFail = async (evaluator: PhpEvaluator): Promise<string> => {
      const values = new PhpValueReader(evaluator, { mask })
      for (const { read } of await values.scopes(0)) await openAll(await read())
      // A replay asks as often for one stop. Each look that left its own code behind would add 36 KB.
      for (let asked = 0; asked < 50; asked++) await values.at('$before')
      return evaluator.evaluate(broken)
    }

    // Act
    const collecting = await atPhpStop({ 'main.php': program }, lookAndFail, {
      memory_limit: '64M',
    })
    const notCollecting = await atPhpStop(
      { 'main.php': program },
      lookAndFail,
      { memory_limit: '96M', 'zend.enable_gc': '0' },
    )

    // Assert
    assert.match(
      collecting.read[0]!,
      /^\{"kind":"failed","message":"PHP reported JsonException in line \d+ of Codebook's reader"\}$/,
    )
    assert.deepEqual(
      [collecting.output, notCollecting.output],
      ['handler true true 64M as large', 'handler true false 96M as large'],
    )
  },
)

// Value: protects=a program that has used up nearly all its memory; fails_when=a look at the end of a long list or of an object with many properties ends it with "Allowed memory size exhausted", a warning of PHP about the limit reaches the program's error handler, the program goes on without any limit, or a program with too little left for a look is looked at and ends; no_claim=the exact amount that has to be free
test(
  'a list of a million elements opens at its end near the memory limit, and the program goes on',
  { skip: skipBelow() },
  async () => {
    // Arrange
    const programWith = (free: string): string => `<?php
$wide = range(1, 1_000_000);
$bag = new stdClass();
for ($i = 0; $i < 100_000; $i++) { $bag->{'p'.$i} = $i; }
$texts = array_fill(0, 10, array_fill(0, 100, str_repeat('t', 4000)));
$warnings = 0;
set_error_handler(function () use (&$warnings) { return (bool) ++$warnings; });
$fill = [];
// Until PHP may take no further block of its two megabytes: one more would end the program.
while (memory_get_usage(true) + 2_097_152 <= 128 * 1024 * 1024) { $fill[] = str_repeat('x', 65_000); }
while (memory_get_usage(true) - memory_get_usage() > ${free}) { $fill[] = str_repeat('x', 1_000); }
$done = true; // @stop
$limit = (int) ini_get('memory_limit');
$fill = null;
echo count($wide), ' ', count((array) $bag), ' ', $warnings, ' ', $limit > 0 ? 'limited' : 'no limit';
`
    const lastOf = async (
      evaluator: PhpEvaluator,
      variable: string,
      offset: number,
    ): Promise<unknown> => {
      const { value } = await askPhpReader(
        evaluator,
        valueRequest(stepsTo(variable), { depth: 1, offset }),
      )
      return value && 'members' in value
        ? [value.members?.length, value.members?.at(-1)?.value]
        : undefined
    }

    // Act
    const { read, exitCode, output } = await atPhpStop(
      { 'main.php': programWith('1_200_000') },
      async (evaluator) => [
        await lastOf(evaluator, 'wide', 999_950),
        await lastOf(evaluator, 'bag', 99_990),
        // An answer so large that the program's own limit does not hold it.
        (
          await askPhpReader(
            evaluator,
            valueRequest(stepsTo('texts'), { depth: 2 }),
          )
        ).isCut,
      ],
      { memory_limit: '128M' },
    )
    const nearer = await atPhpStop(
      { 'main.php': programWith('700_000') },
      (evaluator) =>
        valueAt(new PhpValueReader(evaluator, { mask }), '$warnings'),
      { memory_limit: '128M' },
    )

    // Assert
    assert.deepEqual(read, [
      [
        [50, { kind: 'int', text: '1000000' }],
        [10, { kind: 'int', text: '99999' }],
        true,
      ],
    ])
    assert.deepEqual([exitCode, output], [0, '1000000 100000 0 limited'])
    assert.deepEqual(nearer, {
      read: [
        'could not be read: the program has less than 1 MB left below its memory_limit, and a look would end it',
      ],
      exitCode: 0,
      output: '1000000 100000 0 limited',
    })
  },
)

// Value: protects=a learner who opens several values at once, as the editor does when it shows a paused function; fails_when=the questions reach Xdebug together, which closes a connection on which more than 64 KB wait, so the program goes on without its debugger; no_claim=questions of two pauses
test(
  'ten values opened at once are all answered',
  { skip: skipBelow() },
  async () => {
    // Arrange
    const program = `<?php
$lines = ['tea', 'mug'];
$done = true; // @stop
echo 'went on';
`

    // Act
    const { read, output } = await atPhpStop(
      { 'main.php': program },
      (evaluator) => {
        const reader = new PhpValueReader(evaluator, { mask })
        return Promise.all(
          Array.from({ length: 10 }, () => valueAt(reader, '$lines[1]')),
        )
      },
    )

    // Assert
    assert.deepEqual(read, [Array.from({ length: 10 }, () => "'mug'")])
    assert.equal(output, 'went on')
  },
)

// Value: protects=the connection and the chat from an endless answer; fails_when=an answer has more than its bound of values or bytes, or does not say that something is left out; no_claim=how long a whole program takes to look at
test(
  'an answer keeps its bounds of values and bytes and says that it was cut',
  { skip: skipBelow() },
  async () => {
    // Arrange
    const program = `<?php
$texts = array_fill(0, 10, array_fill(0, 100, str_repeat('t', 4000)));
$many = array_fill(0, 100, array_fill(0, 100, 1));
$loop = [1];
$loop['self'] = &$loop;
$long = [str_repeat('k', 1001) => str_repeat('v', 4097)];
\${str_repeat('n', 1001)} = 'hunter2';
$done = true; // @stop
`
    const sizes: number[] = []
    const cutsOf = async (evaluator: PhpEvaluator): Promise<unknown[]> => {
      const measuring: PhpEvaluator = {
        ...evaluator,
        evaluate: async (expression) => {
          const answer = await evaluator.evaluate(expression)
          sizes.push(Buffer.byteLength(answer))
          return answer
        },
      }
      const cuts: unknown[] = []
      for (const [name, depth] of [
        ['texts', 2],
        ['many', 2],
        ['loop', 40],
        ['long', 1],
      ] as const) {
        const { isCut, value } = await askPhpReader(
          measuring,
          valueRequest(stepsTo(name), { depth }),
        )
        cuts.push(name === 'long' ? value : [name, isCut])
        if (name === 'many') cuts.push(countOf(value!))
      }
      const [locals] = await new PhpValueReader(evaluator, { mask }).scopes(0)
      // A name that is cut cannot be judged either.
      const { name, value } = (await locals!.read()).at(-1)!
      return [...cuts, [name.length, value]]
    }

    // Act
    const { read } = await atPhpStop({ 'main.php': program }, cutsOf)

    // Assert
    assert.deepEqual(read, [
      [
        ['texts', true],
        ['many', true],
        2_000,
        ['loop', false],
        {
          kind: 'array',
          count: 1,
          members: [
            {
              name: { kind: 'long-key', size: 1001 },
              value: { kind: 'string', size: 4097 },
            },
          ],
          naming: {},
        },
        [1001, '[masked]'],
      ],
    ])
    const largest = Math.max(...sizes)
    // The bound is used, not missed by far.
    assert.deepEqual(
      [largest <= PHP_READ_MAX_BYTES, largest > 0.9 * PHP_READ_MAX_BYTES],
      [true, true],
    )
  },
)

// Value: protects=the secrets of a request and of the environment; fails_when=$_SERVER, $argv or another variable of PHP itself stands in a list or can be reached by a path, also when the declaration's own check was passed by; no_claim=a variable of the program that holds a copy
test(
  "PHP's own variables are in no list and at the end of no path",
  { skip: skipBelow() },
  async () => {
    // Arrange
    const program = `<?php
$_SERVER['SECRET'] = 'hunter2';
$_COOKIE['sid'] = 'hunter2';
$sum = 480;
$done = true; // @stop
`

    // Act
    const { read } = await atPhpStop(
      { 'main.php': program },
      async (evaluator) => {
        const [locals] = await new PhpValueReader(evaluator, { mask }).scopes(0)
        const missing = []
        for (const path of [
          stepsTo('_SERVER', 'SECRET'),
          stepsTo('GLOBALS', 'sum'),
          stepsTo('argv'),
          stepsTo('argc'),
        ])
          missing.push(
            (await askPhpReader(evaluator, valueRequest(path))).missing,
          )
        return [rowsOf(await locals!.read()), missing]
      },
    )

    // Assert
    assert.deepEqual(read, [
      [['$sum = 480'], ['not-set', 'not-set', 'not-set', 'not-set']],
    ])
  },
)

// Value: protects=secrets that only the text beside them names; fails_when=the value beside `name => 'password'` or the element after 'Cookie' is shown because the path or the page left its name out; no_claim=names that isSecretName does not know
test(
  'a value that a text beside it calls secret is masked by its path and on every page',
  { skip: skipBelow() },
  async () => {
    // Arrange
    const program = `<?php
final class Setting { public function __construct(private string $name, private mixed $value) {} }
class Token { private array $value = ['raw' => 'hunter2']; protected string $name = 'api_token'; }
final class Child extends Token {}
function setAttribute(string $key, string $value): void {
    $record = ['name' => 'password', 'value' => 'hunter2', 'size' => 7];
    $deep = ['name' => 'password', 'value' => ['raw' => ['x' => 'hunter2']]];
    $plain = ['name' => 'title', 'value' => 'tea'];
    $setting = new Setting('api_token', ['raw' => 'hunter2']);
    $child = new Child();
    $headers = ['Host', 'x', 'Cookie', 'sid=hunter2'];
    $many = [...array_fill(0, 100, 'x'), 'Cookie', 'sid=hunter2', 'Accept', 'y'];
    $fillable = ['name', 'email', 'password', 'remember'];
    $gap = [2 => 'Cookie', 5 => 'x'];
    $done = true; // @stop
}
setAttribute('password', 'hunter2');
`

    // Act
    const { read } = await atPhpStop(
      { 'main.php': program },
      async (evaluator) => {
        const reader = new PhpValueReader(evaluator, { mask })
        const values = []
        for (const path of [
          "$record['value']",
          "$record['size']",
          "$deep['value']['raw']['x']",
          "$plain['value']",
          '$setting->value',
          "$setting->value['raw']",
          "$child->value['raw']",
          '$headers[2]',
          '$headers[3]',
          '$many[101]',
          '$fillable[3]',
          '$value',
          '$key',
        ])
          values.push(`${path} = ${await valueAt(reader, path)}`)
        const [locals] = await reader.scopes(0)
        const many = await reader.at('$many')
        const firstPage = 'variable' in many ? await many.variable.open!() : []
        return {
          values,
          locals: rowsOf(await locals!.read()).slice(0, 2),
          record: await rowsBelow(reader, '$record'),
          setting: await rowsBelow(reader, '$setting'),
          fillable: await rowsBelow(reader, '$fillable'),
          endOfFirstPage: rowsOf(firstPage).slice(-2),
          secondPage: rowsOf(await firstPage.at(-1)!.open!()),
          // The element before the first one that is listed, when it is the one before it in the list.
          before: [
            await textBefore(evaluator, 'headers', 3),
            await textBefore(evaluator, 'headers', 0),
            await textBefore(evaluator, 'gap', 1),
          ],
        }
      },
    )

    // Assert
    assert.deepEqual(read, [
      {
        values: [
          "$record['value'] = [masked]",
          "$record['size'] = 7",
          "$deep['value']['raw']['x'] = [masked]",
          "$plain['value'] = 'tea'",
          '$setting->value = [masked]',
          "$setting->value['raw'] = [masked]",
          "$child->value['raw'] = [masked]",
          "$headers[2] = 'Cookie'",
          '$headers[3] = [masked]',
          '$many[101] = [masked]',
          "$fillable[3] = 'remember'",
          '$value = [masked]',
          "$key = 'password'",
        ],
        locals: ["$key = 'password'", '$value = [masked]'],
        record: [
          "['name'] = 'password'",
          "['value'] = [masked]",
          "['size'] = 7",
        ],
        setting: ["name:private = 'api_token'", 'value:private = [masked]'],
        fillable: [
          "[0] = 'name'",
          "[1] = 'email'",
          "[2] = 'password'",
          "[3] = 'remember'",
        ],
        endOfFirstPage: [
          "[99] = 'x'",
          'not listed = 4 more. Open this row to list them.',
        ],
        secondPage: [
          "[100] = 'Cookie'",
          '[101] = [masked]',
          "[102] = 'Accept'",
          "[103] = 'y'",
        ],
        before: ['Cookie', undefined, undefined],
      },
    ])
  },
)

// Value: protects=what a program marks as sensitive itself; fails_when=an argument with #[\SensitiveParameter] is shown in the paused function, below a declared path, or as the argument of a caller; no_claim=a value that was copied to another variable
test(
  'what the program marks with #[SensitiveParameter] is masked in every frame',
  { skip: skipBelow(PHP_8_2) },
  async () => {
    // Arrange
    const program = `<?php
function connect(#[\\SensitiveParameter] array $dsn, int $port): void {
    $open = function (int $tries, #[\\SensitiveParameter] string $login) use ($port) {
        $copy = $port;
        $done = true; // @stop
    };
    $open(3, 'hunter2');
    $done = true; // @stop
}
connect(['host' => 'hunter2'], 5432);
function view(#[\\SensitiveParameter] string $login, int $size): void { require __DIR__.'/part.php'; }
view('hunter2', 7);
`
    const part = '<?php\n$done = true; // @stop\n'

    // Act
    const { read } = await atPhpStop(
      { 'main.php': program, 'part.php': part },
      async (evaluator, stack) => {
        const reader = new PhpValueReader(evaluator, { mask })
        const seen = []
        for (const level of stack.keys())
          for (const scope of await reader.scopes(level))
            seen.push(rowsOf(await scope.read()))
        const { value } = await askPhpReader(
          evaluator,
          valueRequest(stepsTo('dsn'), { depth: 1 }),
        )
        return [
          ...seen,
          await valueAt(reader, "$dsn['host']"),
          value && 'members' in value,
        ]
      },
    )

    // Assert
    assert.deepEqual(read, [
      [
        // Nobody can tell which argument of a closure was marked.
        [
          '$tries = [masked]',
          '$login = [masked]',
          '$port = 5432',
          '$copy = 5432',
        ],
        ['$dsn = [masked]', '$port = 5432'],
        [],
        'was not set at this stop',
        undefined,
      ],
      [
        ['$dsn = [masked]', '$port = 5432', '$open = Closure'],
        [],
        '[masked]',
        false,
      ],
      [
        // A file has the variables of the function that includes it.
        ['$login = [masked]', '$size = 7'],
        ['$login = [masked]', '$size = 7'],
        [],
        'was not set at this stop',
        undefined,
      ],
    ])
  },
)

// Value: protects=the learner who walks down the call stack; fails_when=the arguments of another function than the selected one are shown, the path of an included file looks like an argument, or an argument without a name is shown although nobody can tell whether it is a secret; no_claim=the other variables of a caller, which PHP does not give
test(
  'each calling frame shows $this and its own arguments, whatever kind of call it is',
  { skip: skipBelow() },
  async () => {
    // Arrange
    const main = `<?php
final class Cart {
    public function __construct(private int $cents) {}
    public static function fixed(int $first, int ...$others): void { require __DIR__.'/part.php'; }
    public function lines(string $title): Generator { yield self::fixed(480, 2, 3); }
}
$walk = function (string $login) {
    foreach ((new Cart(480))->lines('tea') as $_) {}
};
array_map($walk, ['hunter2']);
`
    const part = `<?php
function inPart(int $size) {
    $done = true; // @stop
}
inPart(7);
`

    // Act
    const { read } = await atPhpStop(
      { 'main.php': main, 'part.php': part },
      framesOf,
    )

    // Assert
    assert.deepEqual(read, [
      [
        ['inPart', 'Locals', '$size = 7'],
        ['require', 'Arguments'],
        ['Cart::fixed', 'Arguments', '$first = 480', '$others = array(2)'],
        ['Cart->lines', 'Arguments', '$this = Cart', "$title = 'tea'"],
        ['{closure}', 'Arguments', 'argument 1 = [masked]'],
        ['array_map', 'Arguments', '$callback = Closure', '$array = array(1)'],
        ['{main}', 'Arguments'],
      ],
    ])
  },
)

/** A call that `__call` stands in for, as Laravel makes many. */
const STOOD_IN = `<?php
final class Cart {
    public function __call(string $name, array $arguments): void {
        $done = true; // @stop
    }
}
function total(string $title) { (new Cart())->sum(480); }
total('tea');
`

// Value: protects=the arguments below a call that __call stands in for; fails_when=they are shown one frame too high or too low; no_claim=an Xdebug before 3.3, which the next test covers
test(
  'the frames below a call through __call show their own arguments',
  {
    skip:
      skipBelow() ||
      (COUNTS_CALL_TWICE && 'the Xdebug of this machine is older than 3.3'),
  },
  async () => {
    // Act
    const { read } = await atPhpStop({ 'main.php': STOOD_IN }, framesOf)

    // Assert
    assert.deepEqual(read, [
      [
        [
          'Cart->__call',
          'Locals',
          '$this = Cart',
          "$name = 'sum'",
          '$arguments = array(1)',
        ],
        ['total', 'Arguments', "$title = 'tea'"],
        ['{main}', 'Arguments'],
      ],
    ])
  },
)

// Value: protects=a learner whose Xdebug (3.2, as Debian 12 and Ubuntu 24.04 ship it) counts such a call as two frames; fails_when=a frame shows the arguments of the one beside it; no_claim=the arguments themselves, which PHP cannot tell there
test(
  'an older Xdebug says that it cannot tell the arguments below a call through __call',
  {
    skip:
      skipBelow() ||
      (!COUNTS_CALL_TWICE && 'the Xdebug of this machine is 3.3 or later'),
  },
  async () => {
    // Act
    const { read } = await atPhpStop({ 'main.php': STOOD_IN }, framesOf)

    // Assert
    const refusal =
      'PHP lists the calls above this frame otherwise than Xdebug, because of a generator that yields from another one or a method that __call stands in for, so its arguments cannot be told'
    assert.deepEqual(read, [
      [
        [
          'Cart->__call',
          'Locals',
          '$this = Cart',
          "$name = 'sum'",
          '$arguments = array(1)',
        ],
        ['Cart->sum', 'Arguments', refusal],
        ['total', 'Arguments', refusal],
        ['{main}', 'Arguments', refusal],
      ],
    ])
  },
)

/** A stand-in for PHPUnit's class, whose private names a release can move. */
const testCase = (body: string): string =>
  `<?php\nnamespace PHPUnit\\Framework;\n${body}\n`

/** Tests that run the paused line in each way that can be mistaken: in a test it runs itself, and before a test runs. */
const TESTS = String.raw`<?php
namespace Shop\Tests;
use PHPUnit\Framework\TestCase;
require __DIR__.'/TestCase.php';
function look(): void {
    $done = true; // @stop
}
abstract class SharedCase extends TestCase {
    public function run(): void { look(); }
    public function outer(TestCase $inner): void { $inner->run(); }
    public function names(): void { look(); }
}
final class CartTest extends SharedCase {}
final class InnerTest extends SharedCase {}
`

// Value: protects=whose pause it is: a stop counts only in the chosen test; fails_when=the name of a test, of its class or of its data set is read wrongly from one of the ways PHPUnit 9 to 13 keep it, or the test that a test runs itself is taken for it; no_claim=PHPUnit itself, which this machine need not have
test(
  'the running test is told by the outermost test object, in every way PHPUnit has kept its name',
  { skip: skipBelow() },
  async () => {
    // Arrange
    const nine = testCase(
      `abstract class TestCase { private $name = ''; private $dataName = ''; public function __construct($name = '', $set = '') { $this->name = $name; $this->dataName = $set; } }`,
    )
    const eleven = testCase(
      `abstract class TestCase { private string $methodName; private int|string $dataName = ''; public function __construct(string $name, int|string $set = '') { $this->methodName = $name; $this->dataName = $set; } }`,
    )
    const thirteen = testCase(
      `final class DataSet { private int|string $name; private array $data = []; public function __construct($name) { $this->name = $name; } }
abstract class TestCase { private string $methodName; private DataSet $dataSet; public function __construct(string $name, int|string $set = '') { $this->methodName = $name; $this->dataSet = new DataSet($set); } }`,
    )
    const runs = `${TESTS}
(new CartTest('testTotal'))->run();
(new CartTest('testTotal', 'one "tea"'))->run();
(new CartTest('testTotal', 0))->run();
(new CartTest('testOuter', 'hunter2'))->outer(new InnerTest('testInner'));
(new \\ReflectionClass(CartTest::class))->newInstanceWithoutConstructor()->names();
look();
`

    // Act
    const seen = []
    for (const phpunit of [nine, eleven, thirteen]) {
      const { read } = await atPhpStop(
        { 'main.php': runs, 'TestCase.php': phpunit },
        (evaluator) =>
          new PhpValueReader(evaluator, {
            mask: phpMaskOf('hunter2'),
          }).runningTest(),
      )
      seen.push(read)
    }

    // Assert
    const testClass = 'Shop\\Tests\\CartTest'
    const expected = [
      { testClass, testName: 'testTotal' },
      { testClass, testName: 'testTotal', dataSet: '"one "tea""' },
      { testClass, testName: 'testTotal', dataSet: '#0' },
      { testClass, testName: 'testOuter', dataSet: '"[masked]"' },
      // PHPUnit asks an object without a name for a data provider's sets.
      undefined,
      undefined,
    ]
    assert.deepEqual(seen, [expected, expected, expected])
  },
)

// Value: protects=the learner reads the row of a Pest dataset as Pest's report has it; fails_when=it stands between quotes of PHPUnit's, beside those that Pest writes, or a secret in it is shown; no_claim=Pest itself
test(
  'the row of a Pest dataset is named as Pest names it',
  { skip: skipBelow() },
  async () => {
    // Arrange
    const phpunit = testCase(
      `abstract class TestCase { private string $methodName; private int|string $dataName = ''; public function __construct(string $name, int|string $set = '') { $this->methodName = $name; $this->dataName = $set; } }`,
    )

    // Act
    const { read } = await atPhpStop(
      {
        'main.php': `${TESTS}
(new CartTest('__pest_evaluable_it_adds', 'dataset "one tea"'))->run();
(new CartTest('__pest_evaluable_it_adds', '(4, \\'hunter2\\')'))->run();
`,
        'TestCase.php': phpunit,
      },
      (evaluator) =>
        new PhpValueReader(evaluator, {
          mask: phpMaskOf('hunter2'),
        }).runningTest(),
    )

    // Assert
    assert.deepEqual(
      read.map((running) => running?.dataSet),
      ['dataset "one tea"', "(4, '[masked]')"],
    )
  },
)

// Value: protects=a stop in a test of Pest 1, which PHPUnit knows by one method for all of them; fails_when=the chosen test is not known again, so its stops count as passed outside of it, a row is lost, split at words that belong to the title, or shows a secret; no_claim=Pest itself
test(
  'a test of Pest 1 is told by the name beside its method, and its row by what stands behind the chosen name',
  { skip: skipBelow() },
  async () => {
    // Arrange
    const phpunit = testCase(
      `abstract class TestCase { private $name = ''; private $dataName = ''; public function __construct() { $this->name = '__test'; } }`,
    )
    const generated = (name: string) =>
      `(new CartTest(${JSON.stringify(name).replaceAll('$', '\\$')}))->run();`

    // Act
    const { read } = await atPhpStop(
      {
        'main.php': `<?php
namespace P\\Tests;
require __DIR__.'/TestCase.php';
function look(): void {
    $here = 1; // @stop
}
final class CartTest extends \\PHPUnit\\Framework\\TestCase {
    private string $__description;
    public function __construct(string $description) { $this->__description = $description; parent::__construct(); }
    public function run(): void { look(); }
}
${generated('it adds (4) with (8)')}
${generated('it adds (4) with (8) with ("hunter2", 1)')}
${generated('it takes')}
`,
        'TestCase.php': phpunit,
      },
      (evaluator) =>
        new PhpValueReader(evaluator, {
          mask: phpMaskOf('hunter2'),
          chosenTest: 'it adds (4) with (8)',
        }).runningTest(),
    )

    // Assert
    const testClass = 'P\\Tests\\CartTest'
    assert.deepEqual(read, [
      { testClass, testName: 'it adds (4) with (8)' },
      {
        testClass,
        testName: 'it adds (4) with (8)',
        dataSet: '("[masked]", 1)',
      },
      { testClass, testName: 'it takes' },
    ])
  },
)

// Value: protects=the run that waits for its test; fails_when=a PHPUnit that moved the name of its test makes every stop count as passed outside of the test, in silence; no_claim=reading such a PHPUnit
test(
  'a PHPUnit that keeps its names elsewhere is an error, never a pause outside of the test',
  { skip: skipBelow() },
  async () => {
    // Arrange
    const moved = testCase(
      `abstract class TestCase { protected string $methodName; public function __construct(string $name) { $this->methodName = $name; } }`,
    )
    const withoutSets = testCase(
      `abstract class TestCase { private string $methodName; public function __construct(string $name) { $this->methodName = $name; } }`,
    )

    // Act
    const messages = []
    for (const phpunit of [moved, withoutSets]) {
      const { read } = await atPhpStop(
        {
          'main.php': `${TESTS}\n(new CartTest('testTotal'))->run();\n`,
          'TestCase.php': phpunit,
        },
        (evaluator) =>
          new PhpValueReader(evaluator, { mask })
            .runningTest()
            .catch((error: Error) => error.message),
      )
      messages.push(...read)
    }

    // Assert
    const message =
      'this PHPUnit keeps the name of its running test where Codebook does not know it'
    assert.deepEqual(messages, [message, message])
  },
)
