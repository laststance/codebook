import assert from 'node:assert/strict'
import { test } from 'node:test'

import { atPhpStop, COUNTS_CALL_TWICE, skipBelow } from './utils/phpAtStop'
import { framesOf } from './utils/phpReadings'

/** What a frame says whose arguments nobody can tell. */
const REFUSAL =
  'PHP lists the calls above this frame otherwise than Xdebug, because of a generator that yields from another one or a method that __call stands in for, so its arguments cannot be told'

// Value: protects=a learner who stops in an inner generator, as in Symfony's Mime or Laravel's LazyCollection, and clicks on a caller; fails_when=a frame below `yield from` shows the arguments of another function, `$this` of another object, or a sentence although only one call can be meant; no_claim=generators that are read by a function of PHP
test(
  'below a generator that yields from another one each calling frame shows its own arguments',
  { skip: skipBelow() },
  async () => {
    // Arrange
    const program = `<?php
final class Part {
    public function __construct(private string $type) {}
    public function body(string $leafArg): Generator {
        $done = true; // @stop
        yield $leafArg;
    }
}
function parts(string $partsArg): Generator {
    yield from (new Part('text'))->body('LEAF');
}
function send(
    iterable $chunks,
    string $host,
    int $tries,
): void {
    // A function that calls itself stands on the stack twice.
    if ($tries > 0) {
        send(
            $chunks,
            'mirror.example.org',
            $tries - 1,
        );
        return;
    }
    foreach ($chunks as $chunk) {}
}
send(parts('BODY'), 'example.org', 1);
`

    // Act
    const { read } = await atPhpStop({ 'main.php': program }, framesOf)

    // Assert
    assert.deepEqual(read, [
      [
        ['Part->body', 'Locals', '$this = Part', "$leafArg = 'LEAF'"],
        [
          'send',
          'Arguments',
          '$chunks = Generator',
          "$host = 'mirror.example.org'",
          '$tries = 0',
        ],
        [
          'send',
          'Arguments',
          '$chunks = Generator',
          "$host = 'example.org'",
          '$tries = 1',
        ],
        ['{main}', 'Arguments'],
      ],
    ])
  },
)

// Value: protects=the learner who reads a tree that yields from itself: one of the same calls is taken for the other by its name alone; fails_when=a frame that stands at one line alone is refused, or one that could be two calls shows the arguments of either; no_claim=trees that no function reads with foreach
test(
  'a generator that calls itself shows the arguments where its line tells the call, and a sentence where nothing does',
  { skip: skipBelow() },
  async () => {
    // Arrange
    const byLines = `<?php
function walk(int $depth, string $way): Generator {
    if ($depth === 0) {
        yield 'leaf'; // @stop
        return;
    }
    if ($way === 'from') {
        yield from walk($depth - 1, 'each');
        return;
    }
    foreach (walk($depth - 1, 'from') as $node)
        yield $node;
}
foreach (walk(3, 'from') as $node) {}
`
    const onOneLine = `<?php
function walk(int $depth): Generator {
    if ($depth === 0) {
        yield 'leaf'; // @stop
        return;
    }
    if ($depth % 2) { yield from walk($depth - 1); } else { foreach (walk($depth - 1) as $node) { yield $node; } }
}
foreach (walk(3) as $node) {}
`

    // Act
    const told = await atPhpStop({ 'main.php': byLines }, framesOf)
    const doubted = await atPhpStop({ 'main.php': onOneLine }, framesOf)

    // Assert
    assert.deepEqual(told.read, [
      [
        ['walk', 'Locals', '$depth = 0', "$way = 'each'"],
        ['walk', 'Arguments', '$depth = 2', "$way = 'each'"],
        ['{main}', 'Arguments'],
      ],
    ])
    assert.deepEqual(doubted.read, [
      [
        ['walk', 'Locals', '$depth = 0'],
        ['walk', 'Arguments', REFUSAL],
        ['{main}', 'Arguments'],
      ],
    ])
  },
)

// Value: protects=the arguments below a closure that was made of a method `__call` stands in for (`$builder->where(...)`), and in a fiber; fails_when=they are shown one frame too high; no_claim=an Xdebug before 3.3, which counts such calls twice
test(
  'below a closure of a method that __call stands in for, and in a fiber, the frames show their own arguments',
  {
    skip:
      skipBelow() ||
      (COUNTS_CALL_TWICE && 'the Xdebug of this machine is older than 3.3'),
  },
  async () => {
    // Arrange
    const program = `<?php
final class Builder {
    public function __call(string $name, array $arguments): void {
        $done = true; // @stop
    }
}
function filter(string $column): void {
    $where = (new Builder())->where(...);
    $where('hunter2');
}
function inFiber(string $title): void { filter('price'); }
function run(string $queue): void { (new Fiber('inFiber'))->start('tea'); }
run('high');
`

    // Act
    const { read } = await atPhpStop({ 'main.php': program }, framesOf)

    // Assert
    // The start of the fiber is a call of PHP's own; some releases keep its arguments.
    assert.deepEqual(read[0]!.pop()!.slice(0, 2), ['{fiber}', 'Arguments'])
    assert.deepEqual(read, [
      [
        [
          'Builder->__call',
          'Locals',
          '$this = Builder',
          "$name = 'where'",
          '$arguments = array(1)',
        ],
        ['filter', 'Arguments', "$column = 'price'"],
        ['inFiber', 'Arguments', "$title = 'tea'"],
      ],
    ])
  },
)
