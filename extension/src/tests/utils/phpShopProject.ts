import { realpathSync, symlinkSync } from 'node:fs'
import { dirname, join } from 'node:path'

import { OwnedPhpTestRun } from '../../ownedPhpTestRun'
import { loadPhpTestRunParts } from '../../phpTestRunParts'
import type {
  PhpTestRunInput,
  PhpTestRunQuestion,
} from '../../phpTestRuntimeTypes'
import type { RustLldbEditorApi } from '../../vscodeRustLldbDebugger'

import type { fakeLldbEditor } from './fakeLldbDap'

/** What a data set, a password and the output of the shop's test share; the shop's `.env` names it. */
export const SHOP_SECRET = 'hunter2-of-the-shop'

/** The code under test: line 4 adds the prices, line 6 gives the sum back. */
export const SHOP_CART =
  '<?php\nfunction total(array $prices, string $password): int\n{\n    $sum = array_sum($prices);\n\n    return $sum;\n}\n'

/** A project whose one test runs `total` with two data sets, the first one named after the secret. Its `vendor` folder comes with {@link phpunitOfShop}. */
export const SHOP_PROJECT: Readonly<Record<string, string>> = {
  'composer.json': '{}',
  '.env': `SHOP_KEY=${SHOP_SECRET}\n`,
  // It asks for a coverage report, as many packages do; under a debugger nobody measures one.
  'phpunit.xml':
    '<phpunit><testsuites><testsuite name="t"><directory>tests</directory></testsuite></testsuites><source><include><directory>src</directory></include></source><coverage><report><clover outputFile="clover.xml"/></report></coverage><logging><junit outputFile="junit.xml"/></logging></phpunit>',
  'src/Cart.php': SHOP_CART,
  'tests/CartTest.php': String.raw`<?php
namespace Shop\Tests;
use PHPUnit\Framework\TestCase;
require_once __DIR__.'/../src/Cart.php';
class CartTest extends TestCase
{
    public static function names(): iterable
    {
        yield 'key ${SHOP_SECRET}' => [[4, 8]];
        yield 'two' => [[1]];
    }
    #[\PHPUnit\Framework\Attributes\DataProvider('names')]
    public function testTotal(array $prices): void
    {
        $sum = \total($prices, '${SHOP_SECRET}');
        echo "opened the till with ${SHOP_SECRET}\n";
        if (method_exists($this, 'assertGreaterThan')) { $this->assertGreaterThan(0, $sum); }
    }
}
`,
}

/** A `vendor/bin/phpunit` with the private names of PHPUnit 10 to 13.3; it runs the method of the filter with each data set. */
const SMALL_PHPUNIT = String.raw`<?php
namespace PHPUnit\Framework {
    abstract class TestCase
    {
        private int|string $dataName = '';
        final public function __construct(private string $methodName) {}
        final public function run(int|string $dataName, array $row): void
        {
            $this->dataName = $dataName;
            $this->{$this->methodName}(...$row);
        }
    }
}
namespace {
    $options = array_slice($argv, 1);
    preg_match('~^/\^(.*)::(\w+)\(~', $options[array_search('--filter', $options, true) + 1], $asked);
    require end($options);
    $class = stripslashes($asked[1]);
    foreach ($class::names() as $name => $row) {
        (new $class($asked[2]))->run($name, $row);
    }
    echo "OK\n";
}
`

/** The PHPUnits a test runs the shop with: one written for it, and a real one where the machine names an installed `vendor` folder with it. */
export const SHOP_PHPUNITS = [
  { label: 'a PHPUnit written for this test', vendor: undefined, skip: false },
  {
    label: 'the PHPUnit of CODEBOOK_PHPUNIT_VENDOR',
    vendor: process.env.CODEBOOK_PHPUNIT_VENDOR,
    skip: process.env.CODEBOOK_PHPUNIT_VENDOR
      ? false
      : 'CODEBOOK_PHPUNIT_VENDOR names no vendor folder with a PHPUnit',
  },
]

/** The files that stand for an installed PHPUnit; none where a real `vendor` folder is linked in with {@link linkVendor}. @example phpunitOfShop(undefined)['vendor/bin/phpunit'].startsWith('<?php') // => true */
export function phpunitOfShop(
  vendor: string | undefined,
): Record<string, string> {
  return vendor
    ? {}
    : {
        'vendor/bin/phpunit': SMALL_PHPUNIT,
        'vendor/phpunit/phpunit/src/Runner/Version.php':
          "<?php new VersionId('13.2.0', $path);\n",
      }
}

/** Links an installed `vendor` folder into the project, when a test names one. */
export function linkVendor(folder: string, vendor: string | undefined): void {
  if (vendor) symlinkSync(realpathSync(vendor), join(folder, 'vendor'))
}

/**
 * Makes a `php-test` run in which every part is real but the editor: this machine's PHP and Xdebug, Codebook's debugger, its reader of values and its check of lines.
 *
 * Why it exists: each part has tests of its own with stand-ins for the others; only a run with all of them shows that they fit.
 * Called by the tests of the joined run and of the way from a chat to the replay.
 *
 * @param input - What the service gives a run; a test can give it itself.
 * @param here - The project's folder, the PHP to find first on PATH, the fake editor, and what hears the learner's question. The learner agrees.
 * @returns The run, not prepared yet.
 * @example await (await realPhpTestRun(input, { workspace, php, fake, onQuestion })).prepare()
 */
export async function realPhpTestRun(
  input: PhpTestRunInput,
  here: {
    workspace: string
    php: string
    fake: Awaited<ReturnType<typeof fakeLldbEditor>>
    /** A folder with settings of the learner's PHP, read behind those it reads by itself. */
    settingsFolder?: string
    onQuestion?: (question: PhpTestRunQuestion) => void
  },
): Promise<OwnedPhpTestRun> {
  const { fake } = here
  return new OwnedPhpTestRun({
    ...input,
    ...(await loadPhpTestRunParts()),
    workspace: here.workspace,
    debugger: new fake.debuggerModule.VscodeRustLldbDebugger(
      fake.host,
      fake.editor as unknown as RustLldbEditorApi,
    ),
    confirmRun: async (question) => {
      here.onQuestion?.(question)
      return true
    },
    env: {
      ...process.env,
      ...(here.settingsFolder
        ? {
            PHP_INI_SCAN_DIR: `${process.env.PHP_INI_SCAN_DIR ?? ''}:${here.settingsFolder}`,
          }
        : {}),
      PATH: [dirname(here.php), process.env.PATH].join(':'),
    },
    runClock: {
      now: () => performance.now(),
      set: (callback, delayMs) => {
        const timer = setTimeout(callback, delayMs)
        return (): void => clearTimeout(timer)
      },
    },
  })
}
