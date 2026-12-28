/** The code under test: line 6 adds the prices, line 8 gives the rest back. */
export const TILL =
  '<?php\nnamespace Shop;\n\nfunction total(array $prices, int $off): int\n{\n    $sum = array_sum($prices);\n\n    return $sum - $off;\n}\n'

/** What the closure of the till's test begins at, and the line that follows the call of the tested code. */
export const TILL_TEST_LINES = { closure: 14, afterCall: 16 }

/** A project whose tests are written with Pest: one title stands twice in the file, and one test stands in a block and has a dataset. Its `vendor` folder comes with {@link SMALL_PEST}. */
export const TILL_PROJECT: Readonly<Record<string, string>> = {
  'composer.json': '{"require-dev":{"pestphp/pest":"^4.0"}}',
  'phpunit.xml':
    '<phpunit bootstrap="vendor/autoload.php"><testsuites><testsuite name="t"><directory>tests</directory></testsuite></testsuites></phpunit>',
  'src/Till.php': TILL,
  'tests/Pest.php': '<?php\n',
  'tests/TillTest.php': `<?php

require_once __DIR__.'/../src/Till.php';

use function Shop\\total;

it('is empty', function () {
    expect(total([], 0))->toBe(0);
});

describe('a till\\'s discount', function () {
    beforeEach(fn () => $this->prices = [4, 8]);

    it('takes some_money off', function (int $off) {
        $total = total($this->prices, $off);
        expect($total)->toBe(12 - $off);
    })->with(['three off' => [3], 'none' => [0]]);
});

it('is one line', fn () => expect(total([1], 0))->toBe(1));
`,
}

/** The files that stand for an installed Pest. It names a test, its method and its rows as Pest 4 does, and runs what the filter names. */
export const SMALL_PEST: Readonly<Record<string, string>> = {
  'vendor/autoload.php': '<?php\n',
  'vendor/pestphp/pest/src/Pest.php':
    "<?php\nnamespace Pest;\nfunction version(): string\n{\n    return '4.7.8';\n}\n",
  'vendor/pestphp/pest/src/Support/Str.php':
    '<?php\n// public static function describe(array $describeDescriptions, string $testDescription): string\n',
  'vendor/phpunit/phpunit/src/Runner/Version.php':
    "<?php new VersionId('12.5.33', $path);\n",
  'vendor/bin/pest': String.raw`<?php
namespace PHPUnit\Framework {
    abstract class TestCase
    {
        private int|string $dataName = '';
        final public function __construct(private string $methodName) {}
        final public function run(string $dataName, array $row, array $before): void
        {
            $this->dataName = $dataName;
            foreach ($before as $hook) {
                \Closure::bind($hook, $this, static::class)();
            }
            $this->{$this->methodName}(...$row);
        }
    }
}
namespace {
    final class Declared
    {
        public static array $all = [];
        public static array $blocks = [];
        public static array $hooks = [];
        public array $rows = ['' => []];
        public array $before;
        public function __construct(public string $name, public \Closure $body)
        {
            $this->name = str_repeat('%s → ', count(self::$blocks)).$name;
            $this->name = sprintf($this->name, ...array_map(fn ($title) => '${'`'}'.$title.'${'`'}', self::$blocks));
            $this->before = self::$hooks;
            self::$all[] = $this;
        }
        public function with(array $rows): void
        {
            $this->rows = array_combine(array_map(fn ($name) => 'dataset "'.$name.'"', array_keys($rows)), $rows);
        }
        public function method(): string
        {
            return '__pest_evaluable_'.preg_replace('/[^a-zA-Z0-9_\x80-\xff]/', '_', str_replace(' ', '_', str_replace('_', '__', $this->name)));
        }
    }
    function it(string $title, \Closure $body): Declared { return new Declared('it '.$title, $body); }
    function beforeEach(\Closure $hook): void { Declared::$hooks[] = $hook; }
    function describe(string $title, \Closure $tests): void
    {
        [$blocks, $hooks] = [Declared::$blocks, Declared::$hooks];
        Declared::$blocks[] = $title;
        $tests();
        [Declared::$blocks, Declared::$hooks] = [$blocks, $hooks];
    }
    function expect(mixed $value): object
    {
        return new class($value) {
            public function __construct(private mixed $value) {}
            public function toBe(mixed $wanted): void { echo $this->value === $wanted ? "as expected\n" : "not as expected\n"; }
        };
    }
    $options = array_slice($argv, 1);
    $filter = $options[array_search('--filter', $options, true) + 1];
    require end($options);
    $methods = '';
    foreach (Declared::$all as $test) {
        $methods .= 'public function '.$test->method().'(...$row) { \Closure::bind($this->body, $this, self::class)(...$row); }';
    }
    eval('namespace P\Tests; #[\AllowDynamicProperties] final class TillTest extends \PHPUnit\Framework\TestCase { public \Closure $body; '.$methods.' }');
    foreach (Declared::$all as $test) {
        foreach ($test->rows as $name => $row) {
            if (1 === preg_match($filter, 'Tests\TillTest::'.$test->name.('' === $name ? '' : ' with data set "'.$name.'"'))) {
                $case = new P\Tests\TillTest($test->method());
                $case->body = $test->body;
                $case->run($name, $row, $test->before);
                echo $test->name, ' ran', "\n";
            }
        }
    }
}
`,
}

/** The same till with tests as Pest 1 takes them, which knows no `describe()`: one title goes on where another one ends. Its `vendor` folder comes with {@link SMALL_PEST_ONE}. */
export const TILL_PROJECT_ONE: Readonly<Record<string, string>> = {
  ...TILL_PROJECT,
  'composer.json': '{"require-dev":{"pestphp/pest":"^1.21"}}',
  'tests/TillTest.php': `<?php

require_once __DIR__.'/../src/Till.php';

use function Shop\\total;

it('takes money off', function (int $off) {
    $total = total([4, 8], $off);
    expect($total)->toBe(12 - $off);
})->with(['three off' => [3], [0]]);

it('takes money off with care', function () {
    expect(total([1], 1))->toBe(0);
});
`,
}

/** The files that stand for an installed Pest 1. It runs every test in one method, keeps the name beside it, and writes the row of a dataset behind that name. */
export const SMALL_PEST_ONE: Readonly<Record<string, string>> = {
  'vendor/autoload.php': '<?php\n',
  'vendor/pestphp/pest/src/Pest.php':
    "<?php\nnamespace Pest;\nfunction version(): string\n{\n    return '1.23.1';\n}\n",
  'vendor/phpunit/phpunit/src/Runner/Version.php':
    "<?php new VersionId('9.6.39', __DIR__);\n",
  'vendor/bin/pest': String.raw`<?php
namespace PHPUnit\Framework {
    abstract class TestCase
    {
        private $name = '';
        private $dataName = '';
        public function __construct(string $name) { $this->name = $name; }
    }
}
namespace P\Tests {
    final class TillTest extends \PHPUnit\Framework\TestCase
    {
        private $__description;
        private $__test;
        public function __construct(\Closure $test, string $description)
        {
            [$this->__test, $this->__description] = [$test, $description];
            parent::__construct('__test');
        }
        public function __test(...$row): void { \Closure::bind($this->__test, $this, self::class)(...$row); }
        public function run(array $row): void { $this->__test(...$row); }
    }
}
namespace {
    final class Declared
    {
        public static array $all = [];
        public array $rows = ['' => []];
        public function __construct(public string $name, public \Closure $body) { self::$all[] = $this; }
        public function with(array $rows): void
        {
            $this->rows = [];
            foreach ($rows as $name => $row) {
                $this->rows[' with '.(is_int($name) ? '('.implode(', ', $row).')' : 'data set "'.$name.'"')] = $row;
            }
        }
    }
    function it(string $title, \Closure $body): Declared { return new Declared('it '.$title, $body); }
    function expect(mixed $value): object
    {
        return new class($value) {
            public function __construct(private mixed $value) {}
            public function toBe(mixed $wanted): void { echo $this->value === $wanted ? "as expected\n" : "not as expected\n"; }
        };
    }
    $options = array_slice($argv, 1);
    $filter = $options[array_search('--filter', $options, true) + 1];
    require end($options);
    foreach (Declared::$all as $test) {
        foreach ($test->rows as $name => $row) {
            if (1 === preg_match($filter, 'P\Tests\TillTest::'.$test->name.$name)) {
                (new P\Tests\TillTest($test->body, $test->name.$name))->run($row);
                echo $test->name.$name, ' ran', "\n";
            }
        }
    }
}
`,
}
