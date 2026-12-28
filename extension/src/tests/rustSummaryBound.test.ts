import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'

import { OwnedRustTestRun } from '../ownedRustTestRun'
import {
  RUST_SUMMARY_BOUND_SOURCE,
  rustSummaryBoundCommand,
} from '../utils/rustSummaryBoundCommand'

import { removeTestFolder } from './utils/removeTestFolder'
import { rustTestRunHarness } from './utils/rustTestRunHarness'
import { createRustWorkspace } from './utils/rustWorkspaceFixture'

/** The import of the toolchain's formatters the harness's toolchain gives. */
const FORMATTER_IMPORT =
  'command script import "/rust/lib/rustlib/etc/lldb_lookup.py"'

/** How long one `python3` run of these tests may take before it is ended. */
const PYTHON_RUN_LIMIT_MS = 10_000

/**
 * A stand-in for rustc's `lldb_providers` module with the shape the bound wraps: `summary` builds a struct's summary from the generator `aggregate_field_summary(valobj, _dict)`, which asks each child for its summary by the module's global name, as rustc's formatter does; `nested(levels)` builds a struct inside a struct `levels` deep.
 */
const STAND_IN_PROVIDERS = `class Value:
    def __init__(self, name, children, leaf=None):
        self.name = name
        self.children = children
        self.leaf = leaf
    def GetNumChildren(self):
        return len(self.children)

def summary(valobj, _dict):
    if not valobj.children:
        return valobj.leaf
    return '{' + ', '.join(aggregate_field_summary(valobj, _dict)) + '}'

def aggregate_field_summary(valobj, _dict):
    for child in valobj.children:
        yield child.name + ':' + summary(child, _dict)

def nested(levels):
    value = Value('l%d' % levels, [], '0')
    for level in range(levels - 1, 0, -1):
        value = Value('l%d' % level, [value])
    return Value('root', [value])
`

/**
 * Runs the init command's Python the way LLDB's `script` command does (the text after `script `), `runs` times, then prints what the stand-in module reads: the summary of a struct ten levels deep, whether the module still has `aggregate_field_summary`, and whether the second run left the first wrapper in place.
 * argv: the folder of the stand-in module, the file holding the init command, the number of runs, and `absent` to delete the function before the runs, or `list` to replace it before the runs with one that returns the fields' summaries as a list instead of yielding them.
 */
const DRIVER = `import json
import sys
sys.path.insert(0, sys.argv[1])
import lldb_providers
command = open(sys.argv[2]).read()
if sys.argv[4] == 'absent':
    del lldb_providers.aggregate_field_summary
if sys.argv[4] == 'list':
    def listed_fields(valobj, _dict):
        return [child.name + ':' + lldb_providers.summary(child, _dict) for child in valobj.children]
    lldb_providers.aggregate_field_summary = listed_fields
first = None
for run in range(int(sys.argv[3])):
    exec(command[len('script '):])
    if run == 0:
        first = getattr(lldb_providers, 'aggregate_field_summary', None)
current = getattr(lldb_providers, 'aggregate_field_summary', None)
print(json.dumps({
    'summary': lldb_providers.summary(lldb_providers.nested(10), {}) if current else None,
    'hasFunction': current is not None,
    'wrappedOnce': current is first,
}))
`

/** What the driver prints. */
type DriverReport = {
  summary: string | null
  hasFunction: boolean
  wrappedOnce: boolean
}

/**
 * Runs `python3 -I` with a time limit and gives its stdout.
 * @param args - The arguments after `-I`.
 * @returns The output, or the failure.
 */
function runPython(args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      'python3',
      ['-I', ...args],
      { timeout: PYTHON_RUN_LIMIT_MS, killSignal: 'SIGKILL' },
      (error, stdout) => (error ? reject(error) : resolve(stdout)),
    )
  })
}

/**
 * Says whether `python3` runs on this machine.
 * @returns `true` once `python3 -I -c pass` exited 0.
 */
function hasPython(): Promise<boolean> {
  return runPython(['-c', 'pass']).then(
    () => true,
    () => false,
  )
}

/**
 * Writes the stand-in module, the driver and the bound command into a new folder and runs the driver.
 * @param context - The test, which removes the folder at its end.
 * @param runs - How many times the command runs.
 * @param mode - `absent` deletes `aggregate_field_summary` before the runs; `list` replaces it with a function that returns a list.
 * @returns The driver's report.
 */
async function runBoundUnderPython(
  context: TestContext,
  runs: number,
  mode: 'present' | 'absent' | 'list' = 'present',
): Promise<DriverReport> {
  const folder = await mkdtemp(join(tmpdir(), 'codebook-rust-bound-'))
  context.after(() => removeTestFolder(folder))
  await writeFile(join(folder, 'lldb_providers.py'), STAND_IN_PROVIDERS)
  await writeFile(join(folder, 'driver.py'), DRIVER)
  await writeFile(join(folder, 'command.txt'), rustSummaryBoundCommand())
  const stdout = await runPython([
    join(folder, 'driver.py'),
    folder,
    join(folder, 'command.txt'),
    String(runs),
    mode,
  ])
  return JSON.parse(stdout) as DriverReport
}

/** A run class whose toolchain answers with the given formatter result instead of the harness's. */
function runClassWithFormatters(
  formatters: Awaited<
    ReturnType<
      NonNullable<
        ConstructorParameters<
          typeof OwnedRustTestRun
        >[0]['resolvePrettyPrinter']
      >
    >
  >,
): typeof OwnedRustTestRun {
  return class extends OwnedRustTestRun {
    constructor(
      dependencies: ConstructorParameters<typeof OwnedRustTestRun>[0],
    ) {
      super({ ...dependencies, resolvePrettyPrinter: async () => formatters })
    }
  }
}

// protects=a launch that imports the toolchain's Rust formatters gets the summary bound as the command right after the import, so the debugger stays responsive at a stop whose local owns a large graph (Issue 443 Task 4b, measured: no answer in 5 minutes without it); fails_when=the run drops the bound or puts it before the import, where `lldb_providers` is not loaded yet; no_claim=the real debugger's timing
test('a launch with the toolchain formatters gets the summary bound right after their import', async (context) => {
  // Arrange
  const workspace = await createRustWorkspace(context)
  const harness = rustTestRunHarness(workspace)

  // Act
  await harness.run.prepare()

  // Assert
  const commands = harness.debug.input?.initCommands ?? []
  assert.equal(commands.length, 2)
  assert.equal(commands[0], FORMATTER_IMPORT)
  assert.equal(commands[1], rustSummaryBoundCommand())
  assert.ok(commands[1]?.startsWith('script exec("'))
})

// protects=an older toolchain whose formatters are an import and a sourced `lldb_commands` file gets the bound after both, so the bound wraps a loaded module; fails_when=the bound lands between the two formatter commands or replaces one; no_claim=the contents of lldb_commands
test('a toolchain that also sources lldb_commands gets the summary bound after both formatter commands', async (context) => {
  // Arrange
  const workspace = await createRustWorkspace(context)
  const harness = rustTestRunHarness(workspace, {
    runClass: runClassWithFormatters({
      scriptPath: '/rust/lib/rustlib/etc/lldb_lookup.py',
      initCommands: [
        FORMATTER_IMPORT,
        'command source -s 0 "/rust/lib/rustlib/etc/lldb_commands"',
      ],
    }),
  })

  // Act
  await harness.run.prepare()

  // Assert
  assert.deepEqual(harness.debug.input?.initCommands, [
    FORMATTER_IMPORT,
    'command source -s 0 "/rust/lib/rustlib/etc/lldb_commands"',
    rustSummaryBoundCommand(),
  ])
})

// protects=a toolchain without a formatter file launches with no init command at all, so no Python runs in the debugger for a module that is not there; fails_when=the bound is added without the formatters; no_claim=how values read without formatters
test('a toolchain without a formatter file gets no summary bound', async (context) => {
  // Arrange
  const workspace = await createRustWorkspace(context)
  const harness = rustTestRunHarness(workspace, {
    runClass: runClassWithFormatters(undefined),
  })

  // Act
  await harness.run.prepare()

  // Assert
  assert.deepEqual(harness.debug.input?.initCommands, [])
  assert.equal(harness.run.view().prettyPrintersLoaded, false)
})

// protects=the bound command is one line that hands the debugger's Python exactly the pinned source (its SHA-256 names the source the native check runs in the real debugger), as one JSON string literal Python reads unchanged: ASCII, no double quote, the ellipsis written as an escape; fails_when=the source drifts by a byte, the limit is not 3, or the command breaks into lines; no_claim=that LLDB runs this source (the native probe ran the source without the generator check; the native check of this source is the driving agent's)
test('the summary bound command is one line carrying the verified Python source', () => {
  // Arrange
  const command = rustSummaryBoundCommand()
  const prefix = 'script exec('

  // Act
  const literal = command.slice(prefix.length, -1)
  const decoded: unknown = JSON.parse(literal)

  // Assert
  assert.ok(command.startsWith('script exec("'))
  assert.ok(command.endsWith('")'))
  assert.equal(command.includes('\n'), false)
  assert.equal(decoded, RUST_SUMMARY_BOUND_SOURCE)
  assert.equal(
    createHash('sha256').update(RUST_SUMMARY_BOUND_SOURCE).digest('hex'),
    '4a3e254b2852c41ee42ba589155a873a55c1fadf40f7f06af172ccf1caee5269',
  )
  assert.match(RUST_SUMMARY_BOUND_SOURCE, /^[\x20-\x7e\n]*$/)
  assert.equal(RUST_SUMMARY_BOUND_SOURCE.includes('"'), false)
  assert.ok(
    RUST_SUMMARY_BOUND_SOURCE.endsWith(
      '_codebook_bound_rust_summaries(3)\n_codebook_bound_rust_texts(65536)\n_codebook_bound_rust_lists(4096)\n_codebook_check_rust_tables()\n',
    ),
  )
})

// protects=the bound cuts a summary below the third level of nesting and leaves the levels above it as rustc's formatter writes them: the field at the cut reads the ellipsis (Issue 443 Task 4b); fails_when=the wrapper does not take effect on calls inside the module, cuts at another level, or changes what the levels above read; no_claim=rustc's real formatter (a stand-in of its shape runs here)
test('a summary nested ten levels deep reads fully without the bound and stops at the third level with it', async (context) => {
  // Arrange
  if (!(await hasPython())) return context.skip('python3 is not on PATH')

  // Act
  const unbounded = await runBoundUnderPython(context, 0)
  const bounded = await runBoundUnderPython(context, 1)

  // Assert
  assert.equal(
    unbounded.summary,
    '{l1:{l2:{l3:{l4:{l5:{l6:{l7:{l8:{l9:{l10:0}}}}}}}}}}',
  )
  assert.equal(bounded.summary, '{l1:{l2:{l3:{…}}}}')
})

// protects=a toolchain whose formatter module has no `aggregate_field_summary` (older or future rustc) is left as it is and the command raises nothing, so the launch goes on as without the bound; fails_when=the wrapper installs a function the module never had or throws; no_claim=which toolchains lack the function
test('a formatter module without aggregate_field_summary is left alone by the bound', async (context) => {
  // Arrange
  if (!(await hasPython())) return context.skip('python3 is not on PATH')

  // Act
  const report = await runBoundUnderPython(context, 1, 'absent')

  // Assert
  assert.deepEqual(report, {
    summary: null,
    hasFunction: false,
    wrappedOnce: true,
  })
})

// protects=a toolchain whose `aggregate_field_summary` returns a list instead of yielding (no generator function) is left as it is: the generator wrapper would change what the function returns for every caller, so the summaries read as that toolchain writes them, unbounded; fails_when=the wrapper is installed over a function that is no generator; no_claim=which toolchains ship such a function (1.100.0's is a generator)
test('a formatter module whose aggregate_field_summary returns a list is left alone by the bound', async (context) => {
  // Arrange
  if (!(await hasPython())) return context.skip('python3 is not on PATH')

  // Act
  const report = await runBoundUnderPython(context, 1, 'list')

  // Assert
  assert.deepEqual(report, {
    summary: '{l1:{l2:{l3:{l4:{l5:{l6:{l7:{l8:{l9:{l10:0}}}}}}}}}}',
    hasFunction: true,
    wrappedOnce: true,
  })
})

// protects=running the bound a second time (a second import in one debugger) keeps the first wrapper, so the limit is never applied twice; fails_when=the codebook_bound mark is not checked and a wrapper wraps a wrapper; no_claim=when LLDB would run it twice
test('running the summary bound twice wraps the formatter once', async (context) => {
  // Arrange
  if (!(await hasPython())) return context.skip('python3 is not on PATH')

  // Act
  const report = await runBoundUnderPython(context, 2)

  // Assert
  assert.deepEqual(report, {
    summary: '{l1:{l2:{l3:{…}}}}',
    hasFunction: true,
    wrappedOnce: true,
  })
})

/**
 * Stand-ins for the debugger's `lldb` module and for the readers of rustc's `lldb_providers`, over a program whose memory holds 100,000 bytes of `あ` at address 1000 and nothing elsewhere. `SBProcess.read` keeps the size of every read, so a test sees how much a formatter asked for.
 */
const MEMORY_LLDB = `class SBError:
    failed = False
    def Success(self):
        return not self.failed

class SBProcess:
    read = []
    def ReadMemory(self, address, size, error):
        SBProcess.read.append(size)
        memory = 'あ'.encode('utf-8') * 33334
        if address != 1000 or size > len(memory):
            error.failed = True
            return None
        return memory[:size]
`
const MEMORY_PROVIDERS = `from lldb import SBProcess, SBError

def vec_to_string(vec):
    return 'element by element: %d' % vec.GetNumChildren()

def read_string(process, address, length):
    error = SBError()
    data = process.ReadMemory(address, length, error)
    return '"' + data.decode('utf-8') + '"' if error.Success() else '<error>'

class StdHashMapSyntheticProvider:
    def __init__(self, inner):
        self.inner = inner
        self.update()
    def table(self):
        return self.inner
    def update(self):
        self.size = self.inner.items
        self.valid_indices = list(range(min(self.inner.bucket_mask + 1, 100)))
`

/** Runs the bound, then one Python expression over the stand-ins, and gives what it evaluates to. `Vec(count, address)` is a list of bytes in the program; `Table(bucket_mask, items)` a hash table's counts. */
async function readUnderBound<Reading>(
  context: TestContext,
  expression: string,
): Promise<Reading> {
  const folder = await mkdtemp(join(tmpdir(), 'codebook-rust-reads-'))
  context.after(() => removeTestFolder(folder))
  await writeFile(join(folder, 'lldb.py'), MEMORY_LLDB)
  await writeFile(join(folder, 'lldb_providers.py'), MEMORY_PROVIDERS)
  await writeFile(join(folder, 'command.txt'), rustSummaryBoundCommand())
  await writeFile(
    join(folder, 'driver.py'),
    `import json
import sys
sys.path.insert(0, sys.argv[1])
import lldb
import lldb_providers as providers

class Vec:
    def __init__(self, count, address):
        self.count, self.address = count, address
    def GetNumChildren(self):
        return self.count
    def GetChildAtIndex(self, index):
        return self
    def GetLoadAddress(self):
        return self.address
    def GetProcess(self):
        return lldb.SBProcess()

class Table:
    def __init__(self, bucket_mask, items):
        self.bucket_mask, self.items = bucket_mask, items
    def GetChildMemberWithName(self, name):
        if name == 'table':
            return self
        value = getattr(self, name)
        return type('Count', (), {'GetValueAsUnsigned': lambda _: value})()

exec(open(sys.argv[2]).read()[len('script '):])
print(json.dumps(eval(sys.argv[3])))
`,
  )
  const stdout = await runPython([
    join(folder, 'driver.py'),
    folder,
    join(folder, 'command.txt'),
    expression,
  ])
  return JSON.parse(stdout) as Reading
}

// protects=at a stop whose scope holds a variable the program has not assigned yet, the learner still sees every other value at once: a path whose length reads as billions is not read element by element; fails_when=the debugger answers nothing for minutes and the run ends without values (seen natively on 2026-12-28: no answer in 20 s, 0.02 s with the bound).
test('a path without a value yet, whose length reads as billions, costs one short read', async (context) => {
  // Arrange
  if (!(await hasPython())) return context.skip('python3 is not on PATH')

  // Act
  const reading = await readUnderBound(
    context,
    '[providers.vec_to_string(Vec(140732920755984, 77)), providers.vec_to_string(Vec(12, 1000)), lldb.SBProcess.read]',
  )

  // Assert
  assert.deepEqual(reading, [
    '<error: invalid length>',
    'element by element: 12',
    [4096],
  ])
})

// protects=a text longer than the bound shows its beginning in whole characters and says by its end that more follows; fails_when=the text is read whole, a character is cut in two (rustc's formatter then shows nothing), or a cut text passes for the whole.
test('a text longer than the bound reads as its beginning and an ellipsis', async (context) => {
  // Arrange
  if (!(await hasPython())) return context.skip('python3 is not on PATH')

  // Act
  const [length, end, whole, asked] = await readUnderBound<
    [number, string, string, number[]]
  >(
    context,
    '(lambda text: [len(text), text[-3:], providers.read_string(lldb.SBProcess(), 1000, 6), lldb.SBProcess.read])(providers.read_string(lldb.SBProcess(), 1000, 90000))',
  )

  // Assert
  // 65,536 bytes hold 21,845 whole characters of three bytes; the quotes and the ellipsis come to them.
  assert.equal(length, 21_848)
  assert.equal(end, 'あ…"')
  assert.equal(whole, '"ああ"')
  assert.deepEqual(asked, [65_536, 6])
})

// protects=another script of the learner's debugger that reads a program's memory gets every byte it asks for; fails_when=the bound cuts reads that rustc's formatters did not make.
test('a read of memory by any other script is not bounded', async (context) => {
  // Arrange
  if (!(await hasPython())) return context.skip('python3 is not on PATH')

  // Act
  const length = await readUnderBound(
    context,
    'len(lldb.SBProcess().ReadMemory(1000, 90000, lldb.SBError()))',
  )

  // Assert
  assert.equal(length, 90_000)
})

// protects=a hash map the program has not assigned yet does not hold the debugger, and a real one keeps its entries; fails_when=the formatter walks billions of buckets that are not there, or a real map loses entries.
test('a hash map whose counts no real map can have reads as empty, and a real one keeps its entries', async (context) => {
  // Arrange
  if (!(await hasPython())) return context.skip('python3 is not on PATH')

  // Act
  const sizes = await readUnderBound(
    context,
    '[[map.size, len(map.valid_indices)] for map in [providers.StdHashMapSyntheticProvider(Table(*counts)) for counts in [(7, 5), (0, 0), (6171996216, 3), (7, 4368001280)]]]',
  )

  // Assert
  assert.deepEqual(sizes, [
    [5, 8],
    [0, 1],
    [0, 0],
    [0, 0],
  ])
})
