import assert from 'node:assert/strict'
import { test } from 'node:test'

import { PhpValueReader } from '../phpValueReader'
import { askPhpReader } from '../utils/askPhpReader'

import { atPhpStop, skipBelow, skipWithout } from './utils/phpAtStop'
import { phpMaskOf } from './utils/phpMaskOf'
import { rowsBelow, rowsOf, valueAt, valuesAt } from './utils/phpReadings'

const mask = phpMaskOf()

// Value: protects=what a program marks with #[\SensitiveParameter], on every PHP and wherever the constructor puts it; fails_when=a promoted property shows what its parameter hides, an optional argument that was not passed is shown once the function sets it, or PHP 8.1, which wraps nothing, shows them all; no_claim=a value that is copied to a property without a mark
test(
  'a marked parameter stays masked as a property, without being passed, and as the argument of a caller',
  { skip: skipBelow() },
  async () => {
    // Arrange
    const program = `<?php
trait Keeps { public function __construct(#[\\SensitiveParameter] private string $pin) {} }
final class Mailer {
    public function __construct(
        #[\\SensitiveParameter] private string $key,
        protected int $port,
        #[\\SensitiveParameter] public ?string $unset = null,
    ) {
        $done = true; // @stop
    }
}
final class Replaced { use Keeps; public function __construct() { $this->pin = 'hunter2'; } }
function login(int $tries, #[\\SensitiveParameter] ?string $code = null, #[\\SensitiveParameter] string ...$more): void {
    $code ??= 'hunter2';
    $replaced = new Replaced();
    $done = true; // @stop
}
function connect(#[\\SensitiveParameter] string $dsn, int $port): void { new Mailer($dsn, $port); }
connect('hunter2', 25);
login(3);
`

    // Act
    const { read } = await atPhpStop(
      { 'main.php': program },
      async (evaluator, stack) => {
        const reader = new PhpValueReader(evaluator, { mask })
        const seen = []
        for (const level of stack.keys())
          for (const scope of await reader.scopes(level))
            seen.push(rowsOf(await scope.read()))
        const isMailer = stack.length === 3
        return [
          ...seen,
          await rowsBelow(reader, isMailer ? '$this' : '$replaced'),
          await valuesAt(
            reader,
            isMailer ? ['$this->key', '$this->port'] : ['$code'],
          ),
        ]
      },
    )

    // Assert
    assert.deepEqual(read, [
      [
        [
          '$this = Mailer',
          '$key = [masked]',
          '$port = 25',
          '$unset = [masked]',
        ],
        ['$dsn = [masked]', '$port = 25'],
        [],
        ['key:private = [masked]', 'port:protected = 25', 'unset = [masked]'],
        ['$this->key = [masked]', '$this->port = 25'],
      ],
      [
        [
          '$tries = 3',
          '$code = [masked]',
          '$more = [masked]',
          '$replaced = Replaced',
        ],
        [],
        // Its constructor is not the one that promotes the property, so nobody can tell.
        ['pin:private = [masked]'],
        ['$code = [masked]'],
      ],
    ])
  },
)

// Value: protects=the learner's program: a marked variable that is a reference of PHP is still the program's own; fails_when=a look writes what stands for a secret into the variable, so the program goes on with an object instead of its password; no_claim=references that no mark stands on
test(
  'a marked parameter that is a reference keeps its value after a look',
  { skip: skipBelow() },
  async () => {
    // Arrange
    const program = `<?php
final class Vault { public function __construct(#[\\SensitiveParameter] public mixed $key) {} }
function login(#[\\SensitiveParameter] string &$password, #[\\SensitiveParameter] string $pin): string {
    $check = function () use (&$pin) { return $pin; };
    $vault = new Vault('hunter2');
    $alias = &$vault->key;
    $done = true; // @stop
    return $password.' '.$check().' '.$alias;
}
$password = 'hunter2';
echo login($password, '4711'), ' ', $password;
`

    // Act
    const { read, output } = await atPhpStop(
      { 'main.php': program },
      async (evaluator) => {
        const reader = new PhpValueReader(evaluator, { mask })
        const [locals] = await reader.scopes(0)
        await locals!.read()
        return [
          ...(await rowsBelow(reader, '$vault')),
          ...(await valuesAt(reader, ['$password', '$pin', '$vault->key'])),
        ]
      },
    )

    // Assert
    assert.deepEqual(read, [
      ['key', '$password', '$pin', '$vault->key'].map(
        (name) => `${name} = [masked]`,
      ),
    ])
    assert.equal(output, 'hunter2 4711 hunter2 hunter2')
  },
)

// Value: protects=the password that an exception keeps in its trace, where PHP gives an argument no name; fails_when=an element of `args` is shown in the list, as a declared path, or can be opened; no_claim=a program that copies the arguments out of the trace
test(
  'the arguments in the trace of an exception show their types alone',
  { skip: skipBelow() },
  async () => {
    // Arrange
    const program = `<?php
function connect(string $user, string $password, array $options) { throw new LogicException('refused'); }
function look(string $function, array $args): void {
    try { connect('app', 'hunter2', ['login' => 'hunter2']); }
    catch (LogicException $error) {
        $trace = $error->getTrace();
        $done = true; // @stop
    }
}
look('strlen', ['tea']);
`

    // Act
    const { read } = await atPhpStop(
      { 'main.php': program },
      async (evaluator) => {
        const reader = new PhpValueReader(evaluator, { mask })
        const list = await reader.at("$trace[0]['args']")
        const shown = 'variable' in list ? await list.variable.open!() : []
        const nested = await askPhpReader(evaluator, {
          kind: 'value',
          level: 0,
          path: [
            { kind: 'variable', name: Buffer.from('trace').toString('base64') },
          ],
          depth: 4,
          offset: 0,
        })
        return {
          rows: shown.map(({ name, value, type, open }) => [
            name,
            value,
            type,
            open !== undefined,
          ]),
          paths: await valuesAt(reader, [
            "$trace[0]['args'][1]",
            "$trace[0]['args'][2]['login']",
            "$trace[0]['function']",
            // A function can have variables of these names that are no trace.
            '$args[0]',
          ]),
          isSent: JSON.stringify(nested).includes(
            Buffer.from('hunter2').toString('base64'),
          ),
        }
      },
      { 'zend.exception_ignore_args': '0' },
    )

    // Assert
    assert.deepEqual(read, [
      {
        rows: [
          ['[0]', '[masked]', 'string', false],
          ['[1]', '[masked]', 'string', false],
          ['[2]', '[masked]', 'array', false],
        ],
        paths: [
          "$trace[0]['args'][1] = [masked]",
          "$trace[0]['args'][2]['login'] = [masked]",
          "$trace[0]['function'] = 'connect'",
          "$args[0] = 'tea'",
        ],
        isSent: false,
      },
    ])
  },
)

// Value: protects=a secret whose name stands in the property of a parent class; fails_when=the value is shown because the child class has a property `name` of its own that says nothing; no_claim=names that isSecretPhpName does not know
test(
  'the value beside a name is judged by the names of every class of the object',
  { skip: skipBelow() },
  async () => {
    // Arrange
    const program = `<?php
class Field { private string $name = 'password_confirmation'; private string $value = 'hunter2'; }
final class Titled extends Field { private string $name = 'title'; }
$field = new Titled();
$done = true; // @stop
`

    // Act
    const { read } = await atPhpStop(
      { 'main.php': program },
      async (evaluator) => {
        const reader = new PhpValueReader(evaluator, { mask })
        return [
          await rowsBelow(reader, '$field'),
          await valuesAt(reader, ['$field->value']),
        ]
      },
    )

    // Assert
    assert.deepEqual(read, [
      [
        [
          "name:Field:private = 'password_confirmation'",
          'value:Field:private = [masked]',
          "name:private = 'title'",
        ],
        ['$field->value = [masked]'],
      ],
    ])
  },
)

// Value: protects=the learner whose program sets an alarm, as PHPUnit's time limits and Laravel's queue workers do: its handler runs while Codebook looks; fails_when=the error of the handler reads as an error of Codebook's reader, or the settings of the program stay changed; no_claim=that the program still gets its alarm, which this look takes from it
test(
  'a signal that arrives during a pause ends the look and says so',
  { skip: skipWithout('pcntl') || skipWithout('posix') },
  async () => {
    // Arrange
    const program = `<?php
pcntl_async_signals(true);
pcntl_signal(SIGUSR1, function () { throw new RuntimeException('time limit'); });
$sum = 480;
$process = getmypid();
$done = true; // @stop
echo gc_enabled() ? 'collects' : 'does not collect', ' ', ini_get('memory_limit');
`

    // Act
    const { read, output } = await atPhpStop(
      { 'main.php': program },
      async (evaluator) => {
        const reader = new PhpValueReader(evaluator, { mask })
        const programId = Number(await valueAt(reader, '$process'))
        /** A look during which the alarm goes off, as `ring` arranges it for the expression that reads the value. */
        const interrupted = (ring: (expression: string) => string) =>
          valueAt(
            new PhpValueReader(
              {
                ...evaluator,
                evaluate: (expression) =>
                  evaluator.evaluate(
                    // The first question is about the memory.
                    expression.startsWith('(static function')
                      ? ring(expression)
                      : expression,
                  ),
              },
              { mask },
            ),
            '$sum',
          )
        return [
          await interrupted((expression) => {
            process.kill(programId, 'SIGUSR1')
            return expression
          }),
          // In the middle of the reader, where it has changed the settings of the program.
          await interrupted((expression) =>
            expression.replace(
              '$left = $question',
              () => `\\posix_kill(${programId}, \\SIGUSR1); $left = $question`,
            ),
          ),
          await valueAt(reader, '$sum'),
        ]
      },
      { memory_limit: '64M' },
    )

    // Assert
    const interrupted =
      'could not be read: a signal of the program, such as an alarm, arrived during the pause, and the error that its handler threw ended the look and not the test'
    assert.deepEqual(read, [[interrupted, interrupted, '480']])
    assert.equal(output, 'collects 64M')
  },
)
