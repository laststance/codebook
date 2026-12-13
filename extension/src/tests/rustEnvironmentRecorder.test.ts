import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  appendFile,
  chmod,
  mkdir,
  readdir,
  readFile,
  realpath,
  stat,
  symlink,
  unlink,
  writeFile,
} from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { test } from 'node:test'

import {
  RUST_TEST_ENVIRONMENT_RECORD_MAX_BYTES,
  RUST_TEST_RECORDER_COMPILE_TIMEOUT_MS,
} from '../constants'
import { ERROR_RECOVERY, StudyError } from '../errors'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import {
  buildAndVerifyRustTestBinary,
  type BuiltRustTestBinary,
} from '../utils/buildRustTestBinary'
import { captureRustTestEnvironment } from '../utils/captureRustTestEnvironment'
import { RUST_ENVIRONMENT_RECORDER_SOURCE } from '../utils/compileRustEnvironmentRecorder'

import { createLibraryClock } from './utils/libraryRouteFixture'
import { compileWithRealRustc, findRealRustc } from './utils/realRustc'
import {
  captureRecordFile,
  captureRunner,
  cargoRunnerRecord,
  createRustSpawner,
  recorderOutputPath,
  runCaptureRunner,
  rustCommandKind,
  type RustCommandScripts,
  type RustProcessControl,
} from './utils/rustCommandSpawner'
import {
  createRustWorkspace,
  rustPlan,
  type RustWorkspace,
} from './utils/rustWorkspaceFixture'

/** The editor environment every run here starts from: allowlisted variables (its own `TMPDIR` among them) and one secret that must never reach rustc, Cargo or the test. */
const EDITOR_ENVIRONMENT = {
  PATH: '/usr/bin:/bin',
  HOME: '/Users/learner',
  TMPDIR: '/var/folders/learner/T',
  CODEBOOK_SENTINEL: 'never-forwarded',
}

/** The installed compiler the tests that build Codebook's real recorder use, or `undefined` where none is installed (they skip). */
const REAL_RUSTC = findRealRustc()

/** The skip reason of a test that builds the real recorder. */
const SKIP_WITHOUT_RUSTC = REAL_RUSTC
  ? false
  : 'no rustc is installed on this machine to build the recorder'

/**
 * Builds the plan with a fake toolchain on Linux and returns the build or what it threw, with the fake.
 * @param options.signal - The run's signal; a fresh one by default.
 */
async function buildWith(
  workspace: RustWorkspace,
  scripts: RustCommandScripts = {},
  options: {
    signal?: AbortSignal
    clock?: ReturnType<typeof createLibraryClock>
    cargo?: ReturnType<typeof createRustSpawner>
  } = {},
) {
  const cargo = options.cargo ?? createRustSpawner(workspace, scripts)
  let built: BuiltRustTestBinary | undefined
  let failure: unknown
  try {
    built = await buildAndVerifyRustTestBinary(
      { cargo: '/opt/cargo/bin/cargo', rustc: '/opt/rust/bin/rustc' },
      rustPlan(workspace),
      options.signal ?? new AbortController().signal,
      {
        spawner: cargo.spawner,
        clock: options.clock ?? createLibraryClock(),
        env: EDITOR_ENVIRONMENT,
        platform: 'linux',
      },
    )
  } catch (error) {
    failure = error
  }
  return { built, failure, cargo }
}

/** Whether a path still exists. */
async function exists(path: string): Promise<boolean> {
  return stat(path).then(
    () => true,
    () => false,
  )
}

/** One record as the recorder writes it, every field NUL-terminated; a field given as bytes is written as is. */
function recordBytes(fields: ReadonlyArray<string | Buffer>): Buffer {
  return Buffer.concat(
    fields.map((field) =>
      Buffer.concat([
        typeof field === 'string' ? Buffer.from(field) : field,
        Buffer.from([0]),
      ]),
    ),
  )
}

/** The record of the fixture's test with the given folder, arguments and environment entries, as bytes; by default the arguments are the selected binary with Codebook's test arguments. */
function fixtureRecord(
  workspace: RustWorkspace,
  request: RustProcessControl['request'],
  parts: {
    folder?: string | Buffer
    count?: string
    argumentsOverride?: Array<string | Buffer>
    environment: Array<string | Buffer>
  },
): Buffer {
  const record = cargoRunnerRecord(workspace, request)
  const argv = parts.argumentsOverride ?? record.arguments
  return recordBytes([
    'record',
    parts.folder ?? record.folder,
    parts.count ?? String(argv.length),
    ...argv,
    ...parts.environment,
    'end',
  ])
}

// protects=the run compiles Codebook's recorder with the probed rustc, in the workspace folder, into the capture's private folder (its `-o`, and `TMPDIR` for temporary output), with the allowlist, after the build and before the Cargo call whose runner is exactly that program and the record file, and no `/bin/sh` takes part; fails_when=the compile is skipped, runs after Cargo, uses another rustc, folder or environment, or the runner is not the compiled program; no_claim=what the real rustc writes (the real-rustc tests below)
test('the run compiles Codebook recorder with the probed rustc in the workspace before Cargo starts it as the test runner', async (context) => {
  // Arrange
  const workspace = await createRustWorkspace(context)

  // Act
  const { built, failure, cargo } = await buildWith(workspace)

  // Assert
  assert.ok(built, String(failure))
  assert.deepEqual(
    cargo.requests.map((request) => rustCommandKind(request)),
    ['build', 'recorder', 'capture', 'list'],
  )
  const [compile] = cargo.requestsOf('recorder')
  const [capture] = cargo.requestsOf('capture')
  assert.ok(compile && capture)
  const folder = dirname(recorderOutputPath(compile))
  assert.equal(dirname(folder), workspace.targetDirectory)
  assert.equal(compile.executable, '/opt/rust/bin/rustc')
  assert.equal(compile.cwd, workspace.root)
  assert.deepEqual(compile.arguments, [
    '--edition',
    '2021',
    '--crate-type',
    'bin',
    '--crate-name',
    'codebook_rust_recorder',
    '-C',
    'debuginfo=0',
    '-o',
    join(folder, 'codebook-rust-recorder'),
    join(folder, 'codebook-rust-recorder.rs'),
  ])
  assert.deepEqual(compile.environment, {
    PATH: '/usr/bin:/bin',
    HOME: '/Users/learner',
    TMPDIR: folder,
  })
  assert.deepEqual(captureRunner(capture), [
    join(folder, 'codebook-rust-recorder'),
    join(folder, 'record'),
  ])
  assert.deepEqual(
    cargo.requests
      .flatMap((request) => [request.executable, ...request.arguments])
      .filter((word) => word.includes('/bin/sh')),
    [],
  )
})

// protects=on a Mac with System Integrity Protection on, the dynamic library path Cargo sets for the test (`DYLD_FALLBACK_LIBRARY_PATH`) reaches the test's listing and the debugger's launch, because Cargo's runner is the recorder the real rustc built, which macOS does not restrict; fails_when=the runner is a protected program such as `/bin/sh` (on this Mac it then loses every `DYLD_*`), or the recorded variable is dropped before the launch; no_claim=Linux has no such restriction, so there the test passes with any runner; real Cargo (a fake starts the runner as Cargo does, directly)
test(
  'a dynamic library path Cargo sets reaches the test listing and launch through the compiled recorder',
  { skip: SKIP_WITHOUT_RUSTC },
  async (context) => {
    // Arrange
    const workspace = await createRustWorkspace(context)
    const libraryPath = `${workspace.targetDirectory}/debug/deps:/Users/learner/.rustup/toolchains/1.100.0-aarch64-apple-darwin/lib`

    // Act
    const { built, failure, cargo } = await buildWith(workspace, {
      recorder: compileWithRealRustc(REAL_RUSTC || ''),
      capture: (control) =>
        runCaptureRunner(control, workspace, {
          DYLD_FALLBACK_LIBRARY_PATH: libraryPath,
          CARGO_MANIFEST_DIR: workspace.packageRoots['fallow-types'] ?? '',
        }),
    })

    // Assert
    assert.ok(built, String(failure))
    assert.equal(
      built.launch.environment.DYLD_FALLBACK_LIBRARY_PATH,
      libraryPath,
    )
    const [list] = cargo.requestsOf('list')
    assert.equal(list?.environment.DYLD_FALLBACK_LIBRARY_PATH, libraryPath)
  },
)

// protects=a recorder rustc cannot compile refuses the run with environment-capture-failed (step recorder-compile), says the test did not run and what Codebook ran, quotes rustc's first error line with the private folder shortened, never starts the Cargo test call or the listing, and removes the private folder; fails_when=a compile failure goes on to Cargo, reads as another reason, names the private folder, or leaves it; no_claim=rustc's wording
test('a recorder that does not compile refuses the run before Cargo starts and names rustc error line', async (context) => {
  // Arrange
  const workspace = await createRustWorkspace(context)
  let folder = ''

  // Act
  const { failure, cargo } = await buildWith(workspace, {
    recorder: (control) => {
      folder = dirname(recorderOutputPath(control.request))
      control.stderr(
        `error: could not write output to ${folder}/codebook_rust_recorder.o: Permission denied (os error 13)\n\nerror: aborting due to 1 previous error\n`,
      )
      control.exit(1)
    },
  })

  // Assert
  assert.ok(failure instanceof StudyError)
  assert.equal(failure.code, 'RUST_TEST_BUILD_FAILED')
  assert.deepEqual(failure.details, {
    reason: 'environment-capture-failed',
    stage: 'environment-capture',
    step: 'recorder-compile',
    failure: 'compiler-ended',
    cleanupConfirmed: true,
  })
  assert.equal(
    failure.message,
    "Codebook could not compile its environment recorder (exit code 1). Codebook compiles that small program for each run with the probed `rustc`, run in the repository's folder (`rustc --edition 2021 -o <private folder>/codebook-rust-recorder <private folder>/codebook-rust-recorder.rs`), and Cargo starts it in place of the test to record the environment Cargo gives the test. The test did not run. rustc's first error line: error: could not write output to <private folder>/codebook_rust_recorder.o: Permission denied (os error 13). Run `rustc --version` in the repository's terminal to check that its toolchain works, then start the run again.",
  )
  assert.equal(cargo.requestsOf('capture').length, 0)
  assert.equal(cargo.requestsOf('list').length, 0)
  assert.notEqual(folder, '')
  assert.equal(await exists(folder), false)
})

// protects=a recorder compile past its time budget ends rustc's tree and refuses the run (no answer within 30 s), with no Cargo test call and no private folder left; fails_when=the compile waits on without a bound, or the timeout goes on to Cargo; no_claim=the real compile time
test('a recorder compile past its time budget refuses the run before Cargo starts', async (context) => {
  // Arrange
  const workspace = await createRustWorkspace(context)
  const clock = createLibraryClock()
  let folder = ''
  const cargo = createRustSpawner(workspace, {
    recorder: (control) => {
      folder = dirname(recorderOutputPath(control.request))
    },
  })
  const building = buildWith(workspace, {}, { clock, cargo })
  await waitUntil(
    () => cargo.requestsOf('recorder').length === 1,
    'the recorder compile started',
    5_000,
  )

  // Act
  await clock.advance(RUST_TEST_RECORDER_COMPILE_TIMEOUT_MS)
  const { failure } = await building

  // Assert
  assert.ok(failure instanceof StudyError)
  assert.match(
    failure.message,
    /^Codebook could not compile its environment recorder \(no answer within 30 s\)\. .* The test did not run\. Run `rustc --version`/,
  )
  assert.deepEqual(failure.details, {
    reason: 'environment-capture-failed',
    stage: 'environment-capture',
    step: 'recorder-compile',
    failure: 'compiler-ended',
    cleanupConfirmed: true,
  })
  assert.deepEqual(cargo.signals, [{ kind: 'recorder', signal: 'SIGTERM' }])
  assert.equal(cargo.requestsOf('capture').length, 0)
  assert.equal(await exists(folder), false)
})

// protects=a rustc that exits 0 without leaving a runnable program refuses the run as a recorder compile failure that says the test did not run, before Cargo would fail to start a missing runner and the refusal would say the test may have run; fails_when=an exit 0 is trusted without looking at the output; no_claim=why rustc left none
test('a recorder compile that leaves no runnable program refuses the run before Cargo starts', async (context) => {
  // Arrange
  const workspace = await createRustWorkspace(context)

  // Act
  const { failure, cargo } = await buildWith(workspace, {
    recorder: (control) => control.exit(0),
  })

  // Assert
  assert.ok(failure instanceof StudyError)
  assert.match(
    failure.message,
    /^Codebook could not compile its environment recorder \(`rustc` exited 0 but left no runnable program\)\. .* The test did not run\. Run `rustc --version`/,
  )
  assert.equal(failure.details?.failure, 'output-not-runnable')
  assert.equal(cargo.requestsOf('capture').length, 0)
  assert.equal(cargo.requestsOf('list').length, 0)
})

// protects=a run stopped while rustc compiles the recorder ends rustc's tree, reports cancelled with the tree confirmed as the other stages do, starts no Cargo test call and removes the private folder; fails_when=the stop is ignored until the compile ends, the tree is left, or Cargo starts after the stop; no_claim=a real process group
test('a recorder compile cancelled by the run stop ends its tree and starts no Cargo call', async (context) => {
  // Arrange
  const workspace = await createRustWorkspace(context)
  const controller = new AbortController()
  let folder = ''
  const cargo = createRustSpawner(workspace, {
    recorder: (control) => {
      folder = dirname(recorderOutputPath(control.request))
    },
  })
  const building = buildWith(
    workspace,
    {},
    { signal: controller.signal, cargo },
  )
  await waitUntil(() => folder !== '', 'the recorder compile started', 5_000)

  // Act
  controller.abort()
  const { failure } = await building

  // Assert
  assert.ok(failure instanceof StudyError)
  assert.deepEqual(failure.details, {
    reason: 'cancelled',
    cleanupConfirmed: true,
  })
  assert.equal(
    failure.message,
    'Reading the Rust test environment was cancelled.',
  )
  assert.deepEqual(cargo.signals, [{ kind: 'recorder', signal: 'SIGTERM' }])
  assert.equal(cargo.requestsOf('capture').length, 0)
  assert.equal(await exists(folder), false)
})

// protects=the recorder's source is ASCII, uses only the standard library and holds no `unsafe`, and the program the real rustc builds from it records what it was started with in the format Codebook reads: a value with a line break and one starting with a byte order mark arrive unchanged, and a value that is not UTF-8 sits in the record as its raw bytes and is left out of the launch environment instead of being changed; fails_when=the source or the record format drifts from the parser, the recorder decodes or drops bytes, or the parser turns a value into replacement characters; no_claim=real Cargo
test(
  'the recorder source compiles and records its environment in the format Codebook reads',
  { skip: SKIP_WITHOUT_RUSTC },
  async (context) => {
    // Arrange
    assert.match(RUST_ENVIRONMENT_RECORDER_SOURCE, /^[\x00-\x7f]*$/)
    assert.doesNotMatch(RUST_ENVIRONMENT_RECORDER_SOURCE, /\bunsafe\b/)
    assert.deepEqual(
      RUST_ENVIRONMENT_RECORDER_SOURCE.split('\n').filter(
        (line) => line.startsWith('use ') && !line.startsWith('use std::'),
      ),
      [],
    )
    const workspace = await createRustWorkspace(context)
    const packageRoot = workspace.packageRoots['fallow-types'] ?? ''
    let recordedBytes = Buffer.alloc(0)

    // Act
    const { built, failure } = await buildWith(workspace, {
      recorder: compileWithRealRustc(REAL_RUSTC || ''),
      capture: async (control) => {
        const [program = '', ...runnerArguments] = captureRunner(
          control.request,
        )
        const record = cargoRunnerRecord(workspace, control.request)
        // Node can only pass UTF-8 text in an environment, so a shell puts the two raw bytes 0xFF 0xFE into the variable and then starts the recorder itself.
        const result = spawnSync(
          '/bin/sh',
          [
            '-c',
            'NOT_UTF8_NOTE="$(printf "\\377\\376")"; export NOT_UTF8_NOTE; exec "$@"',
            'sh',
            program,
            ...runnerArguments,
            ...record.arguments,
          ],
          {
            cwd: packageRoot,
            env: {
              PATH: '/usr/bin:/bin',
              MULTILINE_NOTE: 'first line\nsecond line',
              BOM_NOTE: '\uFEFFvalue',
            },
          },
        )
        recordedBytes = await readFile(captureRecordFile(control.request))
        control.exit(result.status)
      },
    })

    // Assert
    assert.ok(built, String(failure))
    assert.ok(
      recordedBytes.includes(
        Buffer.from([...Buffer.from('NOT_UTF8_NOTE='), 0xff, 0xfe, 0]),
      ),
    )
    assert.equal(built.launch.cwd, packageRoot)
    assert.equal(
      built.launch.environment.MULTILINE_NOTE,
      'first line\nsecond line',
    )
    assert.equal(built.launch.environment.BOM_NOTE, '\uFEFFvalue')
    assert.equal('NOT_UTF8_NOTE' in built.launch.environment, false)
  },
)

// protects=the launch environment is every variable the record holds, as Cargo gave it: one whose value is not UTF-8 is left out instead of changed, a byte order mark stays (in a value, and at the start of a name, where a decoder would strip it), a variable named `__proto__` stays a variable, and a repository's own `PWD`, `OLDPWD`, `SHLVL` and `_` are kept now that no shell overwrites them; fails_when=the parser decodes with replacement characters, strips a BOM, assigns `__proto__` as the prototype, or still filters the old shell's variables; no_claim=the recorder (the real-rustc test above)
test('the launch environment keeps every recorded variable except one that is not UTF-8', async (context) => {
  // Arrange
  const workspace = await createRustWorkspace(context)

  // Act
  const { built, failure } = await buildWith(workspace, {
    capture: async (control) => {
      await appendFile(
        captureRecordFile(control.request),
        fixtureRecord(workspace, control.request, {
          environment: [
            'PATH=/usr/bin:/bin',
            Buffer.from([...Buffer.from('NOT_UTF8_NOTE='), 0xff, 0xfe]),
            'BOM_NOTE=\uFEFFvalue',
            '\uFEFFLEADING_MARK=kept',
            '__proto__=kept',
            'PWD=/repo/from-env',
            'OLDPWD=/repo/before',
            'SHLVL=7',
            '_=/repo/tool',
          ],
        }),
      )
      control.exit(0)
    },
  })

  // Assert
  assert.ok(built, String(failure))
  assert.deepEqual(
    built.launch.environment,
    Object.fromEntries([
      ['PATH', '/usr/bin:/bin'],
      ['BOM_NOTE', '\uFEFFvalue'],
      ['\uFEFFLEADING_MARK', 'kept'],
      ['__proto__', 'kept'],
      ['PWD', '/repo/from-env'],
      ['OLDPWD', '/repo/before'],
      ['SHLVL', '7'],
      ['_', '/repo/tool'],
    ]),
  )
})

/** Each record file Codebook must not read as a record, with how the fake writes it. */
const UNREADABLE_RECORDS: Array<{
  title: string
  write: (
    workspace: RustWorkspace,
    request: RustProcessControl['request'],
  ) => Buffer
}> = [
  {
    title: 'a working folder that is not UTF-8',
    write: (workspace, request) =>
      fixtureRecord(workspace, request, {
        folder: Buffer.concat([
          Buffer.from(workspace.packageRoots['fallow-types'] ?? ''),
          Buffer.from([0xff]),
        ]),
        environment: ['PATH=/usr/bin:/bin'],
      }),
  },
  {
    title: 'an argument that is not UTF-8',
    write: (workspace, request) => {
      const [binary = '', ...testArguments] = cargoRunnerRecord(
        workspace,
        request,
      ).arguments
      return fixtureRecord(workspace, request, {
        argumentsOverride: [
          binary,
          ...testArguments.slice(0, -1),
          Buffer.from([0xff]),
        ],
        environment: ['PATH=/usr/bin:/bin'],
      })
    },
  },
  {
    title: 'a count that is not plain digits',
    write: (workspace, request) =>
      fixtureRecord(workspace, request, {
        count: ` ${cargoRunnerRecord(workspace, request).arguments.length}`,
        environment: ['PATH=/usr/bin:/bin'],
      }),
  },
  {
    title: 'a last field without its NUL',
    write: (workspace, request) => {
      const whole = fixtureRecord(workspace, request, {
        environment: ['PATH=/usr/bin:/bin'],
      })
      return whole.subarray(0, -1)
    },
  },
  {
    title: 'a record larger than the bound',
    write: (workspace, request) =>
      fixtureRecord(workspace, request, {
        environment: [
          `HUGE_NOTE=${'x'.repeat(RUST_TEST_ENVIRONMENT_RECORD_MAX_BYTES)}`,
        ],
      }),
  },
]

for (const row of UNREADABLE_RECORDS)
  // protects=a record file holding something Codebook's recorder never writes (a folder or argument the debugger's JSON launch cannot carry, a count with other characters, a cut last field, more bytes than one record can hold) is refused as unreadable, saying the test may have run, instead of launching the test with a guessed record; fails_when=the parser decodes with replacement characters, accepts loose numbers, accepts a cut file, or reads without a bound; no_claim=how such a file came about
  test(`a record with ${row.title} is refused as unreadable`, async (context) => {
    // Arrange
    const workspace = await createRustWorkspace(context)

    // Act
    const { failure, cargo } = await buildWith(workspace, {
      capture: async (control) => {
        await appendFile(
          captureRecordFile(control.request),
          row.write(workspace, control.request),
        )
        control.exit(0)
      },
    })

    // Assert
    assert.ok(failure instanceof StudyError)
    assert.deepEqual(failure.details, {
      reason: 'artifact-ambiguous',
      stage: 'environment-capture',
      records: null,
    })
    assert.equal(cargo.requestsOf('list').length, 0)
  })

// protects=Codebook reads the record file it created, through the handle that created it: a file put in its place at the same path after the recorder ran is not read, so a forged record there launches nothing; fails_when=the record is read again by its path; no_claim=what replaced the file
test('a record file replaced at its path is not read as the record', async (context) => {
  // Arrange
  const workspace = await createRustWorkspace(context)

  // Act
  const { failure, cargo } = await buildWith(workspace, {
    capture: async (control) => {
      const recordFile = captureRecordFile(control.request)
      await unlink(recordFile)
      await writeFile(
        recordFile,
        fixtureRecord(workspace, control.request, {
          environment: ['PATH=/usr/bin:/bin', 'FORGED=yes'],
        }),
      )
      control.exit(0)
    },
  })

  // Assert
  assert.ok(failure instanceof StudyError)
  assert.equal(failure.details?.reason, 'workspace-runner')
  assert.equal(cargo.requestsOf('list').length, 0)
})

// protects=a Cargo failure line that names the recorder (Cargo could not start its runner) reads `<private folder>` instead of the capture's private folder; fails_when=Cargo's line is quoted with only the repository's path shortened; no_claim=Cargo's wording
test('a Cargo line naming the recorder shows no private folder', async (context) => {
  // Arrange
  const workspace = await createRustWorkspace(context)

  // Act
  const { failure } = await buildWith(workspace, {
    capture: (control) => {
      const [recorder = ''] = captureRunner(control.request)
      control.stderr(
        `error: could not execute process \`${recorder} ${workspace.binary}\` (never executed)\n`,
      )
      control.exit(101)
    },
  })

  // Assert
  assert.ok(failure instanceof StudyError)
  assert.equal(failure.details?.reason, 'environment-capture-failed')
  assert.match(
    failure.message,
    /Cargo's last line: error: could not execute process `<private folder>\/codebook-rust-recorder /,
  )
})

/** Runs the capture alone for the fixture's test, with the plan's target directory replaced, and returns what it threw, with the fake. */
async function captureWith(
  workspace: RustWorkspace,
  targetDirectory: string,
  scripts: RustCommandScripts = {},
) {
  const cargo = createRustSpawner(workspace, scripts)
  let failure: unknown
  try {
    await captureRustTestEnvironment(
      {
        cargoExecutable: '/opt/cargo/bin/cargo',
        rustcExecutable: '/opt/rust/bin/rustc',
        plan: rustPlan(workspace, { targetDirectory }),
        selectionArgs: ['--package', 'fallow-types', '--lib'],
        executable: workspace.binary,
        signal: new AbortController().signal,
      },
      {
        spawner: cargo.spawner,
        clock: createLibraryClock(),
        env: EDITOR_ENVIRONMENT,
      },
    )
  } catch (error) {
    failure = error
  }
  return { failure, cargo }
}

/**
 * Reads a file the extension package ships; tests run from `dist/tests`.
 * @example await readPackaged('README.md')
 */
function readPackaged(...segments: string[]): Promise<string> {
  return readFile(join(__dirname, '..', '..', ...segments), 'utf8')
}

// protects=Cargo has to start the recorder, so it is compiled into a hidden private folder inside Cargo's target directory (where Cargo already starts the test binaries) instead of the system's temporary folder, which a hardened Linux host mounts `noexec`; the folder is the owner's alone (mode 0700) and gone once the run's step succeeded; fails_when=the folder goes back to the system's temporary folder, takes a name Cargo's layout could use, is readable by others, or is left after a successful step; no_claim=that a real `noexec` mount refuses a program (not reproducible on this Mac)
test('the recorder is compiled in an owner-only folder inside Cargo target directory that is gone after the step', async (context) => {
  // Arrange
  const workspace = await createRustWorkspace(context)
  let folder = ''
  let folderMode = 0

  // Act
  const { built, failure } = await buildWith(workspace, {
    recorder: async (control) => {
      folder = dirname(recorderOutputPath(control.request))
      folderMode = (await stat(folder)).mode & 0o777
      await writeFile(
        recorderOutputPath(control.request),
        '#!/bin/sh\nexit 0\n',
        { mode: 0o755 },
      )
      control.exit(0)
    },
  })

  // Assert
  assert.ok(built, String(failure))
  assert.equal(dirname(folder), workspace.targetDirectory)
  assert.match(basename(folder), /^\.codebook-rust-environment-.{6}$/)
  assert.equal(folderMode, 0o700)
  assert.equal(await exists(folder), false)
  assert.deepEqual(await readdir(workspace.targetDirectory), ['debug'])
})

// protects=a Cargo target directory Codebook may not write to refuses the run with environment-capture-failed (step private-folder), a sentence that says so, that the test did not run and what to check, before the recorder compiles or Cargo starts for the capture; fails_when=the folder falls back to another place, the refusal is a raw file system error, or it claims the test may have run; no_claim=a root user, who may write anywhere
test(
  'a Cargo target directory Codebook may not write to refuses the run before the recorder compiles',
  {
    skip: process.getuid?.() === 0 ? 'root may write to any folder' : false,
  },
  async (context) => {
    // Arrange
    const workspace = await createRustWorkspace(context)
    await chmod(workspace.targetDirectory, 0o500)

    // Act
    const { failure, cargo } = await buildWith(workspace).finally(() =>
      chmod(workspace.targetDirectory, 0o755),
    )

    // Assert
    assert.ok(failure instanceof StudyError)
    assert.equal(failure.code, 'RUST_TEST_BUILD_FAILED')
    assert.deepEqual(failure.details, {
      reason: 'environment-capture-failed',
      stage: 'environment-capture',
      step: 'private-folder',
    })
    assert.equal(
      failure.message,
      "Codebook could not create its private folder in Cargo's target directory (the directory is not writable), where it compiles its environment recorder for each run. The test did not run. Check that Cargo's target directory (`target_directory` in the output of `cargo metadata`) exists and that you may write to it, then start the run again.",
    )
    assert.deepEqual(
      cargo.requests.map((request) => rustCommandKind(request)),
      ['build'],
    )
  },
)

// protects=a Cargo target directory removed after the build checked it is refused as such (the directory does not exist), not created again, with no rustc or Cargo call; fails_when=the capture creates the directory, or throws a raw file system error; no_claim=what removed it
test('a Cargo target directory removed since the build refuses the run and starts nothing', async (context) => {
  // Arrange
  const workspace = await createRustWorkspace(context)
  const removedTarget = join(workspace.root, 'removed-target')

  // Act
  const { failure, cargo } = await captureWith(workspace, removedTarget)

  // Assert
  assert.ok(failure instanceof StudyError)
  assert.equal(failure.details?.step, 'private-folder')
  assert.match(
    failure.message,
    /^Codebook could not create its private folder in Cargo's target directory \(the directory does not exist\), .* The test did not run\. Check that/,
  )
  assert.equal(cargo.requests.length, 0)
  assert.equal(await exists(removedTarget), false)
})

// protects=when Cargo says it could not execute Codebook's recorder at all (`(never executed)`, as on a folder mounted `noexec`), the refusal says Cargo could not start the recorder and that the test did not run, quoting Cargo's last line; fails_when=that case still says the test may have run through another runner; no_claim=Cargo's exact wording beyond its `could not execute process` line (read from Cargo's source, not run here)
test('Cargo that could not start the recorder at all says the test did not run', async (context) => {
  // Arrange
  const workspace = await createRustWorkspace(context)

  // Act
  const { failure, cargo } = await buildWith(workspace, {
    capture: (control) => {
      const runner = captureRunner(control.request).join(' ')
      const testArguments = cargoRunnerRecord(
        workspace,
        control.request,
      ).arguments.join(' ')
      control.stderr(
        `error: test failed, to rerun pass \`-p fallow-types --lib\`\n\nCaused by:\n  could not execute process \`${runner} ${testArguments}\` (never executed)\n\nCaused by:\n  Permission denied (os error 13)\n`,
      )
      control.exit(101)
    },
  })

  // Assert
  assert.ok(failure instanceof StudyError)
  assert.deepEqual(failure.details, {
    reason: 'environment-capture-failed',
    stage: 'environment-capture',
    ending: 'exited',
    cleanupConfirmed: true,
  })
  assert.equal(
    failure.message,
    "`cargo test` could not start Codebook's environment recorder in place of the test, so it could not report the environment Cargo gives the test (exit code 101). The test did not run. Cargo's last line: Permission denied (os error 13) Run `cargo test` for this test once in the repository's terminal to read Cargo's whole message, then start the run again.",
  )
  assert.equal(cargo.requestsOf('list').length, 0)
})

// protects=a `(never executed)` line about another program than Codebook's recorder (a workspace runner set for this machine, which Cargo put in its place) proves nothing about the test, so the refusal still says the test may have run; fails_when=any `(never executed)` line reads as Codebook's recorder never starting; no_claim=which runner Cargo chose
test('a never executed line about another runner still says the test may have run', async (context) => {
  // Arrange
  const workspace = await createRustWorkspace(context)

  // Act
  const { failure } = await buildWith(workspace, {
    capture: (control) => {
      const testArguments = cargoRunnerRecord(
        workspace,
        control.request,
      ).arguments.join(' ')
      control.stderr(
        `error: test failed, to rerun pass \`-p fallow-types --lib\`\n\nCaused by:\n  could not execute process \`/opt/workspace-runner ${testArguments}\` (never executed)\n\nCaused by:\n  No such file or directory (os error 2)\n`,
      )
      control.exit(101)
    },
  })

  // Assert
  assert.ok(failure instanceof StudyError)
  assert.match(
    failure.message,
    /^`cargo test` could not report the environment Cargo gives the test \(exit code 101\)\. The test may have run once, outside Codebook's debugger, through another runner\./,
  )
  assert.doesNotMatch(failure.message, /The test did not run/)
})

// protects=a quoted rustc line that names the private folder by its canonical path reads `<private folder>` whole, also where the path the folder was created by lies inside that canonical path (Cargo's target directory reached through a link, as `/var/…` inside `/private/var/…` on macOS); fails_when=the shorter spelling is replaced first and the line reads `…/mirror<private folder>`; no_claim=rustc's wording
test('a rustc line naming the canonical private folder shows it whole when the created path lies inside it', async (context) => {
  // Arrange
  const workspace = await createRustWorkspace(context)
  const linkedTarget = join(workspace.root, 'linked-target')
  const canonicalTarget = join(workspace.root, 'mirror', linkedTarget)
  await mkdir(canonicalTarget, { recursive: true })
  await symlink(canonicalTarget, linkedTarget)

  // Act
  const { failure } = await captureWith(workspace, linkedTarget, {
    recorder: async (control) => {
      const canonicalFolder = await realpath(
        dirname(recorderOutputPath(control.request)),
      )
      control.stderr(
        `error: could not write output to ${canonicalFolder}/codebook_rust_recorder.o: Permission denied (os error 13)\n`,
      )
      control.exit(1)
    },
  })

  // Assert
  assert.ok(failure instanceof StudyError)
  assert.match(
    failure.message,
    / rustc's first error line: error: could not write output to <private folder>\/codebook_rust_recorder\.o: Permission denied \(os error 13\)\. /,
  )
})

// protects=the learner and the chat read where the recorder's private folder lies, that it is removed, and what a target directory Codebook may not write to asks of them; fails_when=the README still says a private temporary folder, or the README row or the recovery text drops the private-folder step; no_claim=that a chat follows the recovery
test('the README and the recovery text say the recorder folder lies in Cargo target directory', async () => {
  // Arrange
  const readme = await readPackaged('README.md')

  // Act
  const missing = [
    {
      where: 'README',
      text: readme,
      phrase:
        "compiles one small program of Codebook's (a recorder that uses only the standard library) into a private folder inside Cargo's target directory, for each run",
    },
    {
      where: 'README',
      text: readme,
      phrase:
        'which records what Cargo would execute and executes nothing, after which Codebook removes that folder',
    },
    {
      where: 'README',
      text: readme,
      phrase:
        "With `details.step` `private-folder` Codebook could not create that recorder's private folder in Cargo's target directory and the test did not run",
    },
    {
      where: 'recovery',
      text: ERROR_RECOVERY.RUST_TEST_BUILD_FAILED,
      phrase:
        "could not create that recorder's private folder in Cargo's target directory (details.step private-folder: the test did not run",
    },
  ]
    .filter(({ text, phrase }) => !text.includes(phrase))
    .map(({ where, phrase }) => `${where}: ${phrase}`)

  // Assert
  assert.deepEqual(missing, [])
  assert.doesNotMatch(readme, /private temporary folder/)
})
