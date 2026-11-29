import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import {
  mkdtemp,
  mkdir,
  readFile,
  readdir,
  rm,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'

const utilitySource = new URL('../utils/', import.meta.url)

/** Accepts an exited process or a reaping zombie while still rejecting a running package descendant. @example await assertRetiredProcess(writerPid) */
async function assertRetiredProcess(pid) {
  let lastState = 'unknown'
  for (let attempt = 0; attempt < 50; attempt++) {
    try {
      process.kill(pid, 0)
    } catch (error) {
      if (error.code === 'ESRCH') return
      throw error
    }
    try {
      lastState = execFileSync('ps', ['-o', 'stat=', '-p', String(pid)], {
        encoding: 'utf8',
      }).trim()
    } catch (error) {
      if (error.status === 1) return
      throw error
    }
    if (lastState.startsWith('Z')) return
    await delay(50)
  }
  const details = execFileSync(
    'ps',
    ['-o', 'pid=,ppid=,pgid=,sess=,stat=,command=', '-p', String(pid)],
    { encoding: 'utf8' },
  ).trim()
  assert.fail(
    `Package descendant ${pid} remains active with process state ${lastState}: ${details}`,
  )
}

/** Isolates real lifecycle descendants with a shorter test-only deadline while preserving the runner and output limit. @example const fixture = await commandFixture(context, 'overflow') */
async function commandFixture(
  context,
  scenario,
  cleanupTimeoutMs = 5000,
  writerOwnsGroup = false,
  processTableReadTimeoutMs = undefined,
) {
  const signals = ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGQUIT']
  const originalListeners = Object.fromEntries(
    signals.map((signal) => [signal, process.listeners(signal)]),
  )
  const directory = await mkdtemp(join(tmpdir(), 'codebook-command-'))
  const searchPath = process.env.PATH
  context.after(async () => {
    // The search path leaves the fixture's `ps` before the fixture's folder goes.
    process.env.PATH = searchPath
    // A red-before run can leave the recorded fixture writer alive; never clean up by process name.
    for (const name of ['lifecycle.json', 'writer.json']) {
      const record = await readFile(join(directory, name), 'utf8').catch(
        (error) => {
          if (error.code !== 'ENOENT') throw error
        },
      )
      if (!record) continue
      const { pid } = JSON.parse(record)
      try {
        process.kill(pid, 'SIGKILL')
      } catch (error) {
        if (error.code !== 'ESRCH') throw error
      }
    }
    await rm(directory, { recursive: true, force: true })
    assert.deepEqual(
      Object.fromEntries(
        signals.map((signal) => [signal, process.listeners(signal)]),
      ),
      originalListeners,
    )
  })
  await mkdir(join(directory, 'utils'))
  await writeFile(
    join(directory, 'utils/runPackageCommand.mjs'),
    await readFile(new URL('runPackageCommand.mjs', utilitySource)),
  )
  await writeFile(
    join(directory, 'utils/withPackageOutput.mjs'),
    await readFile(new URL('withPackageOutput.mjs', utilitySource)),
  )
  const constants = (
    await readFile(new URL('packageConstants.mjs', utilitySource), 'utf8')
  )
    .replace(/(export const PACKAGE_COMMAND_TIMEOUT_MS = )[\d_]+;?/, '$15000;')
    .replace(
      /(export const PACKAGE_COMMAND_EXIT_TIMEOUT_MS = )[\d_]+;?/,
      (_, declaration) => `${declaration}${cleanupTimeoutMs};`,
    )
  assert.match(constants, /PACKAGE_COMMAND_TIMEOUT_MS = 5000;/)
  await writeFile(
    join(directory, 'utils/packageConstants.mjs'),
    // A test of a read that never answers gives the read its own short limit.
    processTableReadTimeoutMs === undefined
      ? constants
      : constants.replace(
          /(export const PACKAGE_PROCESS_TABLE_READ_TIMEOUT_MS = )[\d_]+;?/,
          (_, declaration) => `${declaration}${processTableReadTimeoutMs};`,
        ),
  )
  await writeFile(
    join(directory, 'package.json'),
    JSON.stringify({
      name: 'codebook-command-fixture',
      private: true,
      scripts: { build: 'node parent.mjs' },
    }),
  )
  await writeFile(
    join(directory, 'writer.mjs'),
    `import {writeFileSync} from 'node:fs';
writeFileSync('writer.json',JSON.stringify({pid:process.pid}));
process.on('SIGTERM',()=>{});
const hold=setInterval(()=>{},100);
process.on('message',message=>{if(message==='finish'){writeFileSync('completed.txt','child completed');clearInterval(hold);process.disconnect();}});
process.send('ready');
`,
  )
  const action =
    scenario === 'overflow'
      ? "process.stdout.write(Buffer.alloc(9*1024*1024,'x'));"
      : scenario === 'exit'
        ? 'process.exit(2);'
        : scenario === 'success'
          ? "child.send('finish');process.stdout.write('fixture finished\\n');"
          : 'setInterval(()=>{},100);'
  // The parent acts only once a listing of the process table that the package command asked for held the writer. From then on the command knows the writer and its process group, so no scenario depends on a read of the table coming in the few milliseconds between the writer's start and the parent's end, which a loaded machine does not grant.
  await writeFile(
    join(directory, 'parent.mjs'),
    `import{spawn}from'node:child_process';import{existsSync,writeFileSync}from'node:fs';
writeFileSync('lifecycle.json',JSON.stringify({pid:process.pid}));
const child=spawn(process.execPath,['writer.mjs'],{stdio:['ignore','inherit','inherit','ipc'],detached:${writerOwnsGroup}});
child.once('message',()=>{const listed=setInterval(()=>{if(!existsSync('writer-listed'))return;clearInterval(listed);${action}},10);});
`,
  )
  // A `ps` first on the search path: it answers as the real one does and leaves `writer-listed` once a listing the command asked for holds the writer.
  const realPs = execFileSync('sh', ['-c', 'command -v ps'], {
    encoding: 'utf8',
  }).trim()
  const listingDirectory = join(directory, 'listing-ps')
  await mkdir(listingDirectory)
  await writeFile(
    join(listingDirectory, 'ps'),
    `#!/bin/sh
if [ "$*" = "-axo pid=,ppid=,pgid=,stat=" ]; then
  listing=$("${realPs}" "$@") || exit $?
  printf '%s\\n' "$listing"
  if [ -s "${directory}/writer.json" ] && [ ! -e "${directory}/writer-listed" ]; then
    writer=$(tr -cd '0-9' < "${directory}/writer.json")
    if printf '%s\\n' "$listing" | awk -v writer="$writer" '$1 == writer { listed = 1 } END { exit !listed }'; then
      : > "${directory}/writer-listed"
    fi
  fi
else
  exec "${realPs}" "$@"
fi
`,
    { mode: 0o755 },
  )
  process.env.PATH = `${listingDirectory}:${searchPath}`
  const { runPackageCommand } = await import(
    pathToFileURL(join(directory, 'utils/runPackageCommand.mjs')).href
  )
  return { directory, runPackageCommand }
}

for (const [scenario, expectedCode] of [
  ['overflow', 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER'],
  ['exit', 2],
  ['timeout', 'ETIMEDOUT'],
]) {
  // no_claim=a descendant whose parents ended before any read of the process table listed it: the command cannot know it (the fixture's parent waits for that listing)
  test(`a package build failing through ${scenario} retires inherited-output descendants before rejecting`, async (context) => {
    // Arrange
    const fixture = await commandFixture(context, scenario)
    const unrelated = spawn(
      process.execPath,
      ['-e', 'setInterval(()=>{},100);'],
      { stdio: 'ignore' },
    )
    const unrelatedExit = new Promise((resolve) =>
      unrelated.once('exit', resolve),
    )
    context.after(async () => {
      unrelated.kill('SIGKILL')
      await unrelatedExit
    })
    // Act
    let failure
    try {
      await fixture.runPackageCommand('pnpm', ['build'], fixture.directory)
    } catch (error) {
      failure = error
    }
    // Assert
    assert.ok(failure)
    assert.equal(
      failure.code,
      expectedCode,
      JSON.stringify({
        message: failure.message,
        stack: failure.stack,
        errors: failure.errors?.map((error) => ({
          message: error.message,
          code: error.code,
          stack: error.stack,
        })),
      }),
    )
    if (scenario === 'exit')
      assert.match(failure.stderr, /ELIFECYCLE|exit code 2/)
    if (scenario === 'overflow')
      assert.equal(Buffer.byteLength(failure.stdout), 8 * 1024 * 1024)
    for (const name of ['lifecycle.json', 'writer.json']) {
      const { pid } = JSON.parse(
        await readFile(join(fixture.directory, name), 'utf8'),
      )
      await assertRetiredProcess(pid)
    }
    assert.doesNotThrow(() => process.kill(unrelated.pid, 0))
    await assert.rejects(readFile(join(fixture.directory, 'completed.txt')), {
      code: 'ENOENT',
    })
  })
}

test('a successful package build drains its child output and keeps the child result', async (context) => {
  // Arrange
  const fixture = await commandFixture(context, 'success')
  // Act
  const result = await fixture.runPackageCommand(
    'pnpm',
    ['build'],
    fixture.directory,
  )
  // Assert
  assert.match(result.stdout, /fixture finished\n/)
  assert.equal(
    await readFile(join(fixture.directory, 'completed.txt'), 'utf8'),
    'child completed',
  )
  const { pid } = JSON.parse(
    await readFile(join(fixture.directory, 'writer.json'), 'utf8'),
  )
  await assertRetiredProcess(pid)
})

// Value: protects=the result of a package command (a build, a package step) on a machine where many processes come and go; fails_when=a group id that names no process group reaches the stop step, whose argument error replaces the command's own result and leaves the command's real groups running; why_new=Cycle 0046 row 143: at a merge `ps` printed the group id 4294967295 for a process it could not read, and a passing test failed with `TypeError [ERR_INVALID_ARG_TYPE]: The "pid" argument must be of type number. Received type number (-4294967295)`; seam=the `ps` on the search path, replaced by a stand-in that adds such a line for every process
for (const [scenario, expectedOutcome] of [
  ['success', 'returned'],
  ['exit', 'Error: Package command failed: pnpm (2)'],
]) {
  test(`a group id of 4294967295 in the answer of ps does not replace the result of a package command that ends through ${scenario}, and the command's real process groups are still stopped`, async (context) => {
    // Arrange: a `ps` that answers the tracker's listing with every real line and, after each, the same process under the group id 4294967295.
    const fixture = await commandFixture(context, scenario)
    const realPs = execFileSync('sh', ['-c', 'command -v ps'], {
      encoding: 'utf8',
    }).trim()
    const standInDirectory = join(fixture.directory, 'ps-stand-in')
    await mkdir(standInDirectory)
    await writeFile(
      join(standInDirectory, 'ps'),
      `#!/bin/sh
if [ "$*" = "-axo pid=,ppid=,pgid=,stat=" ]; then
  : > "${standInDirectory}/asked"
  "${realPs}" "$@" | awk '{ print; print $1, $2, "4294967295", $4 }'
else
  exec "${realPs}" "$@"
fi
`,
      { mode: 0o755 },
    )
    const searchPath = process.env.PATH
    process.env.PATH = `${standInDirectory}:${searchPath}`
    // Act
    let outcome = 'returned',
      result
    try {
      result = await fixture.runPackageCommand(
        'pnpm',
        ['build'],
        fixture.directory,
      )
    } catch (error) {
      outcome = `${error.name}: ${error.message}`
      result = error
    } finally {
      process.env.PATH = searchPath
    }
    // Assert: the command's own result, with its output, and no process of the command left running.
    assert.equal(outcome, expectedOutcome)
    assert.match(
      scenario === 'success' ? result.stdout : result.stderr,
      scenario === 'success' ? /fixture finished\n/ : /ELIFECYCLE|exit code 2/,
    )
    // Node does not promise a listing's order, so the names are compared in name order.
    assert.deepEqual((await readdir(standInDirectory)).sort(), ['asked', 'ps'])
    for (const name of ['lifecycle.json', 'writer.json']) {
      const { pid } = JSON.parse(
        await readFile(join(fixture.directory, name), 'utf8'),
      )
      await assertRetiredProcess(pid)
    }
  })
}

test('package subprocess arguments remain literal and both diagnostic streams are retained', async (context) => {
  // Arrange
  const fixture = await commandFixture(context, 'success')
  // Act
  const result = await fixture.runPackageCommand(
    process.execPath,
    [
      '-e',
      'process.stdout.write(process.argv[1]);process.stderr.write("diagnostic");',
      ' literal $() `argument` 雪 ',
    ],
    fixture.directory,
  )
  // Assert
  assert.deepEqual(result, {
    stdout: ' literal $() `argument` 雪 ',
    stderr: 'diagnostic',
  })
})

test('an unavailable package executable preserves its spawn error without claiming process cleanup', async (context) => {
  // Arrange
  const fixture = await commandFixture(context, 'success')
  // Act / Assert
  await assert.rejects(
    fixture.runPackageCommand(
      join(fixture.directory, 'unavailable'),
      [],
      fixture.directory,
    ),
    { code: 'ENOENT', stdout: '', stderr: '' },
  )
})

test('descriptor exhaustion preserves the package spawn error and all caller signal handlers', async (context) => {
  // Arrange: cap descriptors only in an isolated process; initialize Node signal handles before exhausting them.
  const fixture = await commandFixture(context, 'success')
  const runner = pathToFileURL(
    join(fixture.directory, 'utils/runPackageCommand.mjs'),
  ).href
  const script = `import {runPackageCommand} from ${JSON.stringify(runner)}; import {openSync,closeSync} from 'node:fs';
const signals=['SIGINT','SIGTERM','SIGHUP','SIGQUIT'];
for(const signal of signals) process.on(signal,()=>{});
const descriptors=[];let exhaustion,failure;
try{for(;;) descriptors.push(openSync('/dev/null','r'));}catch(error){exhaustion=error.code;}
try{await runPackageCommand(process.execPath,['-e','process.exit(0)'],process.cwd());}
catch(error){failure={code:error.code??null,stdout:error.stdout??null,stderr:error.stderr??null};}
finally{for(const descriptor of descriptors) closeSync(descriptor);}
console.log(JSON.stringify({exhaustion,failure,listeners:Object.fromEntries(signals.map(signal=>[signal,process.listenerCount(signal)]))}));`
  // Act
  const result = JSON.parse(
    execFileSync(
      '/bin/sh',
      [
        '-c',
        'ulimit -n 128 && exec "$@"',
        'codebook-descriptor-test',
        process.execPath,
        '--input-type=module',
        '-e',
        script,
      ],
      { cwd: fixture.directory, encoding: 'utf8', timeout: 10_000 },
    ),
  )
  // Assert
  assert.deepEqual(result, {
    exhaustion: 'EMFILE',
    failure: { code: 'EMFILE', stdout: '', stderr: '' },
    listeners: { SIGINT: 1, SIGTERM: 1, SIGHUP: 1, SIGQUIT: 1 },
  })
  await assert.rejects(readFile(join(fixture.directory, 'lifecycle.json')), {
    code: 'ENOENT',
  })
})

/** Exercises terminal-group interruption through a real package parent after its lifecycle writer is ready. @example await interruptPackageParent(context, fixture, 'SIGINT') */
async function interruptPackageParent(
  context,
  fixture,
  signal,
  callerHandlesSignal = false,
) {
  const runner = pathToFileURL(
    join(fixture.directory, 'utils/runPackageCommand.mjs'),
  ).href
  await writeFile(
    join(fixture.directory, 'codebook.vsix'),
    'previous verified archive',
  )
  const outputHelper = pathToFileURL(
    join(fixture.directory, 'utils/withPackageOutput.mjs'),
  ).href
  const script = `import {runPackageCommand} from ${JSON.stringify(runner)}; import {withPackageOutput} from ${JSON.stringify(outputHelper)}; import {writeFileSync} from 'node:fs'; import {join} from 'node:path';
let signalsHandled=0;
${callerHandlesSignal ? `process.on(${JSON.stringify(signal)},()=>{signalsHandled++;});` : ''}
try { await withPackageOutput(join(process.cwd(),'codebook.vsix'),async({candidate})=>{writeFileSync(candidate,'unfinished candidate');await runPackageCommand('pnpm',['build'],process.cwd());}); }
catch(error) { writeFileSync('interrupt-result.json',JSON.stringify({code:error.code,signal:error.signal,signalsHandled,remainingListeners:Object.fromEntries(['SIGINT','SIGTERM','SIGHUP','SIGQUIT'].map(signal=>[signal,process.listenerCount(signal)]))})); ${callerHandlesSignal ? '' : 'throw error;'} }
`
  const parent = spawn(
    process.execPath,
    ['--input-type=module', '-e', script],
    { cwd: fixture.directory, detached: true, stdio: 'ignore' },
  )
  const exited = new Promise((resolve, reject) => {
    parent.once('error', reject)
    parent.once('exit', (code, signal) => resolve({ code, signal }))
  })
  context.after(async () => {
    if (parent.exitCode === null && parent.signalCode === null) {
      try {
        process.kill(-parent.pid, 'SIGKILL')
      } catch (error) {
        if (error.code !== 'ESRCH') throw error
      }
    }
    await exited
  })
  // The writer's record is whole once it ends with its brace: the file exists, empty, a moment before its text is written, and a signal in that moment would end the writer with an empty record.
  let ready = false
  const readyDeadline = Date.now() + 10_000
  while (!ready && Date.now() < readyDeadline) {
    ready = await readFile(join(fixture.directory, 'writer.json'), 'utf8').then(
      (record) => record.endsWith('}'),
      (error) => {
        if (error.code === 'ENOENT') return false
        throw error
      },
    )
    // gstack-timing-ok: a poll within the 10 s budget above, not a fixed wait; the assertion after the loop reports a record that never came.
    if (!ready) await delay(10)
  }
  assert.equal(
    ready,
    true,
    'The real pnpm lifecycle writer must exist before terminal interruption.',
  )
  process.kill(-parent.pid, signal)
  return await exited
}

for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGQUIT']) {
  test(
    `interrupting the package foreground group with ${signal} retires descendants and package scratch while preserving the previous archive`,
    { timeout: 15_000 },
    async (context) => {
      // Arrange
      const fixture = await commandFixture(context, 'timeout')
      // Act
      const exit = await interruptPackageParent(context, fixture, signal)
      // Assert
      assert.deepEqual(exit, { code: 1, signal: null })
      assert.deepEqual(
        JSON.parse(
          await readFile(
            join(fixture.directory, 'interrupt-result.json'),
            'utf8',
          ),
        ),
        {
          code: 'ABORT_ERR',
          signal,
          signalsHandled: 0,
          remainingListeners: { SIGINT: 0, SIGTERM: 0, SIGHUP: 0, SIGQUIT: 0 },
        },
      )
      assert.equal(
        await readFile(join(fixture.directory, 'codebook.vsix'), 'utf8'),
        'previous verified archive',
      )
      assert.deepEqual(
        (await readdir(fixture.directory)).filter((name) =>
          name.startsWith('.codebook-package-'),
        ),
        [],
      )
      for (const name of ['lifecycle.json', 'writer.json']) {
        const { pid } = JSON.parse(
          await readFile(join(fixture.directory, name), 'utf8'),
        )
        await assertRetiredProcess(pid)
      }
    },
  )
}

for (const scenario of ['exit', 'success']) {
  test(`unconfirmed cleanup after command ${scenario} rejects without losing the original failure identity`, async (context) => {
    // Arrange: stop the real group, but inject an inconclusive existence probe at a zero cleanup deadline.
    const fixture = await commandFixture(context, scenario, 0)
    const sendSignal = process.kill.bind(process)
    const killMock = context.mock.method(process, 'kill', (pid, signal) =>
      pid < 0 && signal === 0 ? true : sendSignal(pid, signal),
    )
    // Act
    let failure
    try {
      await fixture.runPackageCommand('pnpm', ['build'], fixture.directory)
    } catch (error) {
      failure = error
    } finally {
      killMock.mock.restore()
    }
    // Assert
    assert.ok(failure)
    if (scenario === 'exit') {
      assert.ok(failure instanceof AggregateError)
      assert.equal(failure.code, 2)
      assert.equal(failure.signal, null)
      assert.equal(failure.errors[0].code, 2)
      assert.match(
        failure.errors[1].message,
        /did not exit before cleanup deadline/,
      )
      assert.match(failure.stderr, /ELIFECYCLE|exit code 2/)
    } else {
      assert.match(failure.message, /did not exit before cleanup deadline/)
      assert.match(failure.stdout, /fixture finished\n/)
    }
  })
}

test(
  'a caller-owned interrupt handler runs once and survives package descendant cleanup',
  { timeout: 15_000 },
  async (context) => {
    // Arrange
    const fixture = await commandFixture(context, 'timeout')
    // Act
    const exit = await interruptPackageParent(context, fixture, 'SIGINT', true)
    // Assert
    assert.deepEqual(exit, { code: 0, signal: null })
    assert.equal(
      await readFile(join(fixture.directory, 'codebook.vsix'), 'utf8'),
      'previous verified archive',
    )
    assert.deepEqual(
      (await readdir(fixture.directory)).filter((name) =>
        name.startsWith('.codebook-package-'),
      ),
      [],
    )
    assert.deepEqual(
      JSON.parse(
        await readFile(
          join(fixture.directory, 'interrupt-result.json'),
          'utf8',
        ),
      ),
      {
        code: 'ABORT_ERR',
        signal: 'SIGINT',
        signalsHandled: 1,
        remainingListeners: { SIGINT: 1, SIGTERM: 0, SIGHUP: 0, SIGQUIT: 0 },
      },
    )
    for (const name of ['lifecycle.json', 'writer.json']) {
      const { pid } = JSON.parse(
        await readFile(join(fixture.directory, name), 'utf8'),
      )
      await assertRetiredProcess(pid)
    }
  },
)

test('an interruption during cleanup retains its identity when the successful command cannot confirm group exit', async (context) => {
  // Arrange: a real successful child reaches a failing cleanup probe while its signal ownership is still active.
  const fixture = await commandFixture(context, 'success')
  const sendSignal = process.kill.bind(process)
  const existingListeners = process.listeners('SIGHUP')
  const killMock = context.mock.method(process, 'kill', (pid, signal) => {
    if (pid < 0 && signal === 0) {
      process.emit('SIGHUP')
      // An answer the command cannot read. EPERM is none: a group of ended processes answers it, and the command then asks the process table (the test of that answer is below).
      throw Object.assign(new Error('Injected cleanup probe failure'), {
        code: 'EIO',
      })
    }
    return sendSignal(pid, signal)
  })
  // Act
  let failure
  try {
    await fixture.runPackageCommand('pnpm', ['build'], fixture.directory)
  } catch (error) {
    failure = error
  } finally {
    killMock.mock.restore()
  }
  // Assert
  assert.ok(failure instanceof AggregateError)
  assert.equal(failure.code, 'ABORT_ERR')
  assert.equal(failure.signal, 'SIGHUP')
  assert.equal(failure.errors[0].code, 'ABORT_ERR')
  assert.equal(failure.errors[1].code, 'EIO')
  assert.match(failure.stdout, /fixture finished\n/)
  assert.deepEqual(process.listeners('SIGHUP'), existingListeners)
})

// Value: protects=a package command that succeeded returns its result when its process groups hold only processes that have ended and wait to be reaped: macOS answers EPERM for a signal to such a group; fails_when=that answer counts as a failed cleanup, so on a loaded machine, where ended processes stay unreaped for longer, a build that succeeded is reported as failed with "kill EPERM"; why_new=96 runs of this file at 24 at once (Cycle 0154) showed it, and no test made the signal answer EPERM; seam=process.kill answers every signal to a group with EPERM, as macOS does once only zombies are left, while the command's real processes have ended; no_claim=a group that answers EPERM while one of its processes still runs (the wait that follows reports it at its deadline)
test('a package build that succeeded returns its result when its process groups answer EPERM because only ended processes are left', async (context) => {
  // Arrange
  const fixture = await commandFixture(context, 'success')
  const sendSignal = process.kill.bind(process)
  const killMock = context.mock.method(process, 'kill', (pid, signal) => {
    if (pid < 0)
      throw Object.assign(new Error('kill EPERM'), {
        code: 'EPERM',
        syscall: 'kill',
      })
    return sendSignal(pid, signal)
  })
  // Act
  let outcome = 'returned',
    result
  try {
    result = await fixture.runPackageCommand(
      'pnpm',
      ['build'],
      fixture.directory,
    )
  } catch (error) {
    outcome = `${error.name}: ${error.message}`
    result = error
  } finally {
    killMock.mock.restore()
  }
  // Assert
  assert.equal(outcome, 'returned')
  assert.match(result.stdout, /fixture finished\n/)
  const { pid } = JSON.parse(
    await readFile(join(fixture.directory, 'writer.json'), 'utf8'),
  )
  await assertRetiredProcess(pid)
})

// Value: protects=a descendant in a process group of its own that started while a slow read of the process table was under way is retired before the command rejects; fails_when=the command signals only the groups that the read under way saw, so on a loaded machine a group started after that read began keeps running after the build was given up (the interrupt tests of this file failed so in 3 of 96 runs at 24 at once, Cycle 0154); why_new=the scenarios above read the table in a few milliseconds, and pnpm ends its lifecycle script's own group when it ends, which hides a group the command missed; seam=a `ps` first on the search path whose first listing answers after the command's time limit with the table as it was at its start, and a writer that the fixture's parent starts in a process group of its own, which pnpm does not end; no_claim=a descendant whose parents ended before any read listed it
test(
  'a package build that exceeds its time limit retires a descendant in its own process group that started while a slow read of the process table was under way',
  { timeout: 30_000 },
  async (context) => {
    // Arrange: the first listing the command asks for answers after 6 s, later than the fixture's limit of 5 s, with the table as it was before the build started anything.
    const fixture = await commandFixture(context, 'timeout', 5000, true)
    const listingPs = execFileSync('sh', ['-c', 'command -v ps'], {
      encoding: 'utf8',
    }).trim()
    const slowDirectory = join(fixture.directory, 'slow-first-listing')
    await mkdir(slowDirectory)
    await writeFile(
      join(slowDirectory, 'ps'),
      `#!/bin/sh
if [ "$*" = "-axo pid=,ppid=,pgid=,stat=" ] && mkdir "${slowDirectory}/first" 2>/dev/null; then
  listing=$("${listingPs}" "$@")
  sleep 6
  printf '%s\\n' "$listing"
else
  exec "${listingPs}" "$@"
fi
`,
      { mode: 0o755 },
    )
    const searchPath = process.env.PATH
    process.env.PATH = `${slowDirectory}:${searchPath}`
    // Act
    let failure
    try {
      await fixture.runPackageCommand('pnpm', ['build'], fixture.directory)
    } catch (error) {
      failure = error
    } finally {
      process.env.PATH = searchPath
    }
    // Assert
    assert.equal(failure?.code, 'ETIMEDOUT')
    for (const name of ['lifecycle.json', 'writer.json']) {
      const { pid } = JSON.parse(
        await readFile(join(fixture.directory, name), 'utf8'),
      )
      await assertRetiredProcess(pid)
    }
  },
)

// Value: protects=a read of the process table that never answers does not hold the package command: the read is ended at its limit, the groups the command knows are still signalled, and the command rejects with its own failure; fails_when=the read has no limit, so a `ps` that hangs when the command stops keeps the command from returning and its known descendants running; why_new=every other test's `ps` answers; seam=a `ps` first on the search path that answers no listing once the command's own listing held the writer, and a read limit of 1 s in the fixture's copy of the constants; no_claim=how long the real limit of 10 s is right for
test(
  'a package build that failed still returns and retires its known descendants when the reads of the process table stop answering',
  { timeout: 40_000 },
  async (context) => {
    // Arrange: the fixture's parent exits with 2 once a listing held the writer; from that listing on no listing answers.
    const fixture = await commandFixture(context, 'exit', 5000, false, 1000)
    const listingPs = execFileSync('sh', ['-c', 'command -v ps'], {
      encoding: 'utf8',
    }).trim()
    const silentDirectory = join(fixture.directory, 'silent-listing')
    await mkdir(silentDirectory)
    await writeFile(
      join(silentDirectory, 'ps'),
      `#!/bin/sh
if [ "$*" = "-axo pid=,ppid=,pgid=,stat=" ] && [ -e "${fixture.directory}/writer-listed" ]; then
  exec sleep 30
else
  exec "${listingPs}" "$@"
fi
`,
      { mode: 0o755 },
    )
    const searchPath = process.env.PATH
    process.env.PATH = `${silentDirectory}:${searchPath}`
    // Act
    const startedAt = Date.now()
    let failure
    try {
      await fixture.runPackageCommand('pnpm', ['build'], fixture.directory)
    } catch (error) {
      failure = error
    } finally {
      process.env.PATH = searchPath
    }
    const returnedWithinMs = Date.now() - startedAt
    // Assert: the command's own failure, well before a hanging read would have let it go, and no descendant left running.
    assert.equal(failure?.code, 2)
    assert.ok(
      returnedWithinMs < 20_000,
      `the command returned after ${returnedWithinMs} ms`,
    )
    for (const name of ['lifecycle.json', 'writer.json']) {
      const { pid } = JSON.parse(
        await readFile(join(fixture.directory, name), 'utf8'),
      )
      await assertRetiredProcess(pid)
    }
  },
)

for (const [signals, expectedSignal] of [
  [['SIGHUP'], 'SIGHUP'],
  [['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGQUIT'], 'SIGINT'],
]) {
  test(`successful cleanup after ${signals.join(' then ')} rejects with the first interruption`, async (context) => {
    // Arrange: emit owned-phase signals when the real successful child's group is checked for retirement.
    const fixture = await commandFixture(context, 'success')
    const sendSignal = process.kill.bind(process)
    let signalled = false
    const killMock = context.mock.method(process, 'kill', (pid, signal) => {
      if (pid < 0 && signal === 0 && !signalled) {
        signalled = true
        for (const interruption of signals) process.emit(interruption)
      }
      return sendSignal(pid, signal)
    })
    // Act
    let failure
    try {
      await fixture.runPackageCommand('pnpm', ['build'], fixture.directory)
    } catch (error) {
      failure = error
    } finally {
      killMock.mock.restore()
    }
    // Assert
    assert.equal(signalled, true)
    assert.ok(failure instanceof Error)
    assert.equal(failure instanceof AggregateError, false)
    assert.equal(failure.code, 'ABORT_ERR')
    assert.equal(failure.signal, expectedSignal)
    assert.match(failure.stdout, /fixture finished\n/)
    assert.equal(
      await readFile(join(fixture.directory, 'completed.txt'), 'utf8'),
      'child completed',
    )
    for (const name of ['lifecycle.json', 'writer.json']) {
      const { pid } = JSON.parse(
        await readFile(join(fixture.directory, name), 'utf8'),
      )
      assert.throws(() => sendSignal(pid, 0), { code: 'ESRCH' })
    }
  })
}
