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
      hasPestTests: false,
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

// Value: protects=a Pest file is told apart from one without tests, and a file PHP cannot parse is quoted; fails_when=the learner reads "declares no class" for either; no_claim=every function Pest has
test(
  'tests of Pest and a file that PHP cannot parse are told',
  php,
  async (context) => {
    // Act
    const pest = await read(
      context,
      "<?php uses(Tests\\TestCase::class);\nit('adds', function () { expect(1)->toBe(1); });\n",
    )
    const noPest = await read(
      context,
      '<?php $app->test(1); Page::it(2); function describe() {}\n',
    )
    const broken = await read(
      context,
      '<?php\nclass ATest\n{\n    function testA( {}\n}\n',
    )

    // Assert
    assert.deepEqual(
      [pest.answer, noPest.answer],
      [
        { classes: [], hasPestTests: true },
        { classes: [], hasPestTests: false },
      ],
    )
    assert.match(
      'syntaxError' in broken.answer ? broken.answer.syntaxError : '',
      /^syntax error, unexpected .* on line 4$/,
    )
  },
)
