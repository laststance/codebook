import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { test, type TestContext } from 'node:test'
import { promisify } from 'node:util'

import { listenOnLoopback } from '../ownDebugServer'
import type { PhpCompiler } from '../phpDebugTypes'
import { PHP_LINE_CHECK } from '../phpLineCheckPaths'
import { isProcessGone } from '../utils/isProcessGone'
import { readPhpCodeLines } from '../utils/readPhpCodeLines'

import { folderWith } from './utils/bashUnderDebugger'
import { REAL_PHPS } from './utils/realPhp'
import { untilTrue } from './utils/untilTrue'

/** A file whose first statement would leave a mark when it ran. */
const CART = `<?php
file_put_contents(__DIR__ . '/ran', '1');

/** What a cart costs. */
class Cart
{
    // The tax comes later.
    public function total(array $amounts): int
    {
        return array_sum(
            array_filter(
                $amounts,
                fn ($amount) => $amount > 0,
            ),
        );
    }
}
`

const project = async (context: TestContext, files: Record<string, string>) => {
  const folder = await folderWith(files)
  context.after(() => folder.dispose())
  return folder
}

const never = (): AbortSignal => new AbortController().signal

for (const { label, skip, real } of REAL_PHPS) {
  // Value: protects=the learner reads before the question that a stop stands on a comment, inside a statement or beyond the file, and which lines near it do hold code; fails_when=a line without code is given or one with code is missing; no_claim=lines further away than ten.
  test(`${label} names the lines that hold code`, { skip }, async (context) => {
    // Arrange
    const { at } = await project(context, { 'Cart.php': CART })
    const linesNear = (line: number) =>
      readPhpCodeLines(
        real,
        { realPath: at('Cart.php'), lines: [line] },
        never(),
      )

    // Act
    const nearComment = await linesNear(7)
    const beyondEnd = await linesNear(25)

    // Assert
    assert.deepEqual(nearComment, { codeLines: [2, 10, 13, 16] })
    assert.deepEqual(beyondEnd, { codeLines: [16] })
  })

  // Value: protects=nothing of the project runs before the learner agreed, whether Codebook's debugger answers, nobody listens, or the connection breaks at once; fails_when=the file's first statement ran in one of the three; no_claim=other ways to read a file.
  test(
    `${label} runs nothing of the file, with a debugger and without`,
    {
      skip,
    },
    async (context) => {
      // Arrange
      const { at } = await project(context, { 'Cart.php': CART })
      const cutting = createServer((socket) => socket.destroy())
      const cutPort = await listenOnLoopback(cutting)
      context.after(() => cutting.close())
      // Not the synchronous form: the server that cuts the connection runs in this process.
      const compileWith = (port: number) =>
        promisify(execFile)(
          real.php,
          [
            '-n',
            ...[
              `zend_extension=${real.xdebugFile}`,
              ...(real.opcacheFile
                ? [`zend_extension=${real.opcacheFile}`]
                : []),
              'opcache.enable_cli=1',
              'xdebug.mode=debug',
              'xdebug.start_with_request=yes',
              'xdebug.client_host=127.0.0.1',
              `xdebug.client_port=${port}`,
            ].flatMap((setting) => ['-d', setting]),
            PHP_LINE_CHECK.script,
            at('Cart.php'),
          ],
          { env: { ...real.environment }, timeout: 20_000 },
        )

      // Act
      await readPhpCodeLines(
        real,
        { realPath: at('Cart.php'), lines: [10] },
        never(),
      )
      const withoutListener = await compileWith(1)
      const withCutConnection = await compileWith(cutPort)

      // Assert
      const compiled =
        'codebook-php-lines {"isCompiled":true,"message":null,"line":null}'
      assert.ok(withoutListener.stdout.includes(compiled))
      assert.ok(withCutConnection.stdout.includes(compiled))
      assert.equal(existsSync(at('ran')), false)
    },
  )

  // Value: protects=the learner reads PHP's own sentence about a file it cannot compile, not that every line is empty; fails_when=lines are given, or the sentence is OPcache's; no_claim=files that only fail when they run.
  test(
    `${label} says why it cannot compile a file`,
    {
      skip,
    },
    async (context) => {
      // Arrange
      const { at } = await project(context, {
        'open.php': '<?php\nfunction total() { return 1;\n',
        'twice.php': '<?php\nuse Shop\\Cart;\nuse Tax\\Cart;\n',
        'both.php': '<?php\nabstract final class Cart {}\n',
      })
      const answerFor = (name: string) =>
        readPhpCodeLines(real, { realPath: at(name), lines: [2] }, never())

      // Act / Assert
      assert.deepEqual(await answerFor('open.php'), {
        syntaxError: "Unclosed '{' on line 2",
      })
      assert.deepEqual(await answerFor('twice.php'), {
        syntaxError:
          'Cannot use Tax\\Cart as Cart because the name is already in use on line 3',
      })
      assert.deepEqual(await answerFor('both.php'), {
        syntaxError:
          'Cannot use the final modifier on an abstract class on line 2',
      })
    },
  )

  // Value: protects=a PHP whose Xdebug cannot tell lines is no proof that a file holds no code; fails_when=lines are given although the known file's did not come; no_claim=which PHP that is: OPcache before Xdebug is the measured one.
  test(
    `${label} that does not know the known file is refused`,
    {
      skip,
    },
    async (context) => {
      // Arrange: a debugger that is not there, as behind a security tool.
      const { at } = await project(context, { 'Cart.php': CART, php: '' })
      writeFileSync(
        at('php'),
        `#!/bin/sh\nfor option do case $option in xdebug.client_port=*) shift; set -- "$@" xdebug.client_port=1;; *) shift; set -- "$@" "$option";; esac; done\nexec '${real.php}' "$@"\n`,
      )
      chmodSync(at('php'), 0o755)

      // Act / Assert
      await assert.rejects(
        readPhpCodeLines(
          { ...real, php: at('php') },
          { realPath: at('Cart.php'), lines: [10] },
          never(),
        ),
        new Error('PHP did not say which lines of a known file hold code.'),
      )
    },
  )

  // Value: protects=a file that is gone by then is no file without code; fails_when=an empty list is given; no_claim=nothing more.
  test(`${label} that cannot read the file says so`, { skip }, async () => {
    await assert.rejects(
      readPhpCodeLines(
        real,
        { realPath: '/nowhere/Cart.php', lines: [1] },
        never(),
      ),
      new Error('PHP could not read the file.'),
    )
  })
}

/** A PHP that never ends, and writes its process id. */
const hangingPhp = async (context: TestContext) => {
  const { at } = await project(context, {
    php: '#!/bin/sh\necho $$ >"$(dirname "$0")/pid"\nexec sleep 120\n',
  })
  const compiler: PhpCompiler = {
    php: at('php'),
    environment: { PATH: '/usr/bin:/bin' },
    xdebugFile: '/xdebug.so',
    readingSettings: {},
  }
  return {
    compiler,
    at,
    started: (): Promise<number> =>
      untilTrue(
        () =>
          existsSync(at('pid'))
            ? Number(/^(\d+)\n$/.exec(readFileSync(at('pid'), 'utf8'))?.[1])
            : 0,
        'the started PHP',
      ),
  }
}

// Value: protects=a run that is stopped while PHP is asked leaves no process and ends with that reason; fails_when=the check waits on or PHP is left; no_claim=nothing more.
test('a check that is stopped ends its PHP', async (context) => {
  // Arrange
  const { compiler, at, started } = await hangingPhp(context)
  const stop = new AbortController()
  const checked = assert.rejects(
    readPhpCodeLines(
      compiler,
      { realPath: at('php'), lines: [1] },
      stop.signal,
    ),
    new Error('The run was stopped.'),
  )
  const processId = await started()

  // Act
  stop.abort(new Error('The run was stopped.'))

  // Assert
  await checked
  await untilTrue(() => isProcessGone(processId), 'the end of PHP')
})

// Value: protects=a PHP that hangs does not hold the run for ever; fails_when=the check is still open after ten seconds, lines are given, or PHP is left; no_claim=how the plan words it.
test('a PHP that does not end within ten seconds is refused', async (context) => {
  // Arrange
  const { compiler, at, started } = await hangingPhp(context)
  context.mock.timers.enable({ apis: ['setTimeout'] })
  const checked = assert.rejects(
    readPhpCodeLines(compiler, { realPath: at('php'), lines: [1] }, never()),
    new Error('PHP did not end while it was asked which lines hold code.'),
  )
  const processId = await started()

  // Act
  context.mock.timers.tick(10_000)
  context.mock.timers.reset()

  // Assert
  await checked
  await untilTrue(() => isProcessGone(processId), 'the end of PHP')
})
