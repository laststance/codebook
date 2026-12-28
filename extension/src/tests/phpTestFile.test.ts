import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { test, type TestContext } from 'node:test'

import { buildPhpEnvironment } from '../utils/buildPhpEnvironment'
import { findExecutable } from '../utils/findExecutable'
import { readPhpTestFile } from '../utils/readPhpTestFile'

import { folderWith } from './utils/folderWith'
import { NO_PHP, NO_PHP_8_2 } from './utils/phpOnThisMachine'

const php = { skip: NO_PHP }

/** Reads a test file with this text, which writes `ran` beside itself when PHP runs any of it. */
async function read(context: TestContext, text: string) {
  const project = await folderWith({ 'ATest.php': text })
  context.after(() => project.dispose())
  const environment = buildPhpEnvironment(process.env)
  const answer = await readPhpTestFile(
    {
      php: (await findExecutable('php', environment.PATH ?? '')) ?? '',
      environment,
      folder: project.folder,
      signal: context.signal,
    },
    { realPath: project.at('ATest.php'), path: 'tests/ATest.php' },
  )
  return { answer, hasRun: existsSync(project.at('ran')) }
}

// Value: protects=the class and its methods are told as PHP reads the file, and none of the file runs; fails_when=a class in a text, an anonymous class, `X::class` or a method of a closure's class is taken for the test, a name is resolved to another namespace, or the top level of the file runs before the learner is asked; no_claim=classes that code declares while it runs
test(
  'a test file tells its classes with their namespaces and methods, and nothing of it runs',
  { skip: NO_PHP_8_2 },
  async (context) => {
    // Act
    const { answer, hasRun } = await read(
      context,
      String.raw`<?php
namespace Shop\Tests;

use PHPUnit\Framework\{Assert, TestCase as Base};
use Shop\Testing\Cases;
use function Shop\total;

file_put_contents(__DIR__.'/ran', '');
$text = 'class InText extends Base {}'; // class InComment extends Base {}
$name = Base::class;

abstract class SharedTest extends Base { function testShared() {} }

/** class InDocComment */
#[Group('a')]
final readonly class ATest extends Base
{
    const CLASS_NAME = 'x';

    public function testOne(): void
    {
        $inner = new class extends Base { function testInner() {} };
        $run = function () { return "{$this->list} and ${'$'}{a}"; };
        function helper() {}
    }

    protected static function &list(): array { return []; }
}

class OfTrait extends Base { use Helpers; }
class OfParent extends Cases\FeatureTest {}
class OfRelative extends namespace\SharedTest {}
class Plain {}
interface Marker { function a(); }
`,
    )

    // Assert
    assert.deepEqual(answer, {
      classes: [
        {
          name: 'Shop\\Tests\\SharedTest',
          isAbstract: true,
          hasParent: true,
          methods: ['testShared'],
          mayInheritTests: false,
        },
        {
          name: 'Shop\\Tests\\ATest',
          isAbstract: false,
          hasParent: true,
          methods: ['testOne', 'list'],
          mayInheritTests: false,
        },
        {
          name: 'Shop\\Tests\\OfTrait',
          isAbstract: false,
          hasParent: true,
          methods: [],
          mayInheritTests: true,
        },
        {
          name: 'Shop\\Tests\\OfParent',
          isAbstract: false,
          hasParent: true,
          methods: [],
          mayInheritTests: true,
        },
        {
          name: 'Shop\\Tests\\OfRelative',
          isAbstract: false,
          hasParent: true,
          methods: [],
          mayInheritTests: true,
        },
        {
          name: 'Shop\\Tests\\Plain',
          isAbstract: false,
          hasParent: false,
          methods: [],
          mayInheritTests: false,
        },
      ],
      pestTests: [],
    })
    assert.equal(hasRun, false)
  },
)

// Value: protects=a class whose parent only has the short name TestCase is not taken for a plain PHPUnit test; fails_when=Laravel's own `Tests\TestCase`, from which a test inherits others, is read as PHPUnit's; no_claim=what that class holds
test(
  'a parent is known by its imported name, in a namespace with braces and in none',
  php,
  async (context) => {
    // Act
    const answers = await Promise.all(
      [
        '<?php namespace Tests { class ATest extends TestCase { function testA() {} } }',
        '<?php use Tests\\TestCase; class ATest extends TestCase { function testA() {} }',
        '<?php class ATest extends \\PHPUnit\\Framework\\TestCase { function testA() {} }',
        '<?php namespace { use PHPUnit\\Framework; class ATest extends Framework\\TestCase { function testA() {} } }',
      ].map(async (text) => (await read(context, text)).answer),
    )

    // Assert
    assert.deepEqual(
      answers.map(
        (answer) =>
          'classes' in answer &&
          answer.classes.map(({ name, mayInheritTests }) => [
            name,
            mayInheritTests,
          ]),
      ),
      [
        [['Tests\\ATest', true]],
        [['ATest', true]],
        [['ATest', false]],
        [['ATest', false]],
      ],
    )
  },
)

// Value: protects=a test of Pest is told by the title a reader sees in the file and by its blocks, and none of the file runs; fails_when=an escaped quote changes a title, the running test (`test()`), a call inside a test, a hook or a dataset passes for a declared test, or a title that a variable holds is told as text; no_claim=what Pest makes of a title
test(
  'a file of Pest tells its tests with their titles and blocks, and nothing of it runs',
  php,
  async (context) => {
    // Act
    const { answer, hasRun } = await read(
      context,
      String.raw`<?php
use function Pest\Laravel\get;
uses(Tests\TestCase::class)->in('Feature');
file_put_contents(__DIR__.'/ran', '');
function openTill() { return test()->till; }

beforeEach(function () { test()->actingAs(it('no test')); });
dataset('prices', fn () => [it('no test either')]);

it('doesn\'t "add" $1', function () { test('is no test')->skip(); expect(1)->toBe(1); })->with([it('nor this')]);
test("costs \"\$2\"", fn () => 1);
\it('joins ' . 'two texts');
foreach (['tea', 'milk'] as $name) {
    it("sells $name", function () {});
}
describe('a till', function () {
    test('is open');
    describe($name, function () {
        todo('closes', null);
    });
    describe("at \u{1F319}", fn () => it('sleeps'));
})->group('slow');
$app->test('no'); Page::it('no'); new Test('no');
class OfPhpunit { function testOne() { it('is no test of the file'); } }
`,
    )

    // Assert
    assert.ok('pestTests' in answer)
    assert.deepEqual(answer.pestTests, [
      { title: 'doesn\'t "add" $1', isIt: true, blocks: [] },
      { title: 'costs "$2"', isIt: false, blocks: [] },
      { title: 'joins two texts', isIt: true, blocks: [] },
      { title: null, isIt: true, blocks: [] },
      { title: 'is open', isIt: false, blocks: ['a till'] },
      { title: 'closes', isIt: false, blocks: ['a till', null] },
      { title: 'sleeps', isIt: true, blocks: ['a till', null] },
    ])
    assert.equal(hasRun, false)
  },
)

// Value: protects=a file without tests and a file PHP cannot parse are told apart; fails_when=the learner reads "declares no class" for a file with an error; no_claim=none
test(
  'a file without tests and one that PHP cannot parse are told',
  php,
  async (context) => {
    // Act
    const noPest = await read(
      context,
      '<?php $app->test(1); Page::it(2); function describe() {}\n',
    )
    const broken = await read(
      context,
      '<?php\nclass ATest\n{\n    function testA( {}\n}\n',
    )

    // Assert
    assert.deepEqual(noPest.answer, { classes: [], pestTests: [] })
    assert.match(
      'syntaxError' in broken.answer ? broken.answer.syntaxError : '',
      /^syntax error, unexpected .* on line 4$/,
    )
  },
)
