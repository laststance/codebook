import assert from 'node:assert/strict'
import { chmod, mkdtemp, realpath, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import type { DebugProtocol } from '@vscode/debugprotocol'
import type * as vscode from 'vscode'

import type { ExpectedLldbLaunch } from '../lldbDebugAdapter'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import { readFileIdentity } from '../utils/readFileIdentity'
import { withLocatedBreakpoints } from '../utils/withLocatedBreakpoints'

import { dapFrame, fakeLldbEditor } from './utils/fakeLldbDap'
import { removeTestFolder } from './utils/removeTestFolder'

/** The message every refused launch without a valid token gets. */
const NOT_FROM_LAUNCH_JSON =
  "Codebook Rust debugging is started by Codebook's rust-test run, not directly from launch.json."

/** What the adapter hands its owner. */
type Owner = {
  events: DebugProtocol.Event[]
  protocolFailures: string[]
  exits: Array<number | null>
}

/**
 * The launch Codebook registers for one test, with an owner that records what the adapter hands it.
 * @param overrides - Fields replaced as given.
 */
function expectedLaunch(overrides: Partial<ExpectedLldbLaunch> = {}) {
  const owner: Owner = { events: [], protocolFailures: [], exits: [] }
  const expected: ExpectedLldbLaunch = {
    workspace: '/repo',
    sessionName: 'codebook rust test rust-run-1',
    lldbDapExecutable: '/Library/Developer/CommandLineTools/usr/bin/lldb-dap',
    program: '/repo/target/debug/deps/pantry_types-1a2b3c',
    args: [
      '--exact',
      'near_misses::tests::nearest_label_finds_typo',
      '--nocapture',
      '--test-threads=1',
    ],
    cwd: '/repo/crates/types',
    env: { PATH: '/usr/bin:/bin', RUST_MIN_STACK: '16777216' },
    adapterEnv: { PATH: '/usr/bin:/bin' },
    initCommands: [
      'command script import "/rust/lib/rustlib/etc/lldb_lookup.py"',
    ],
    isStopAdmitted: () => false,
    onDapEvent: (event) => owner.events.push(event),
    onDapResponse: () => undefined,
    onAdapterExit: (code) => owner.exits.push(code),
    onProtocolFailure: (reason) => owner.protocolFailures.push(reason),
    ...overrides,
  }
  return { expected, owner }
}

/** The editor's session for a configuration, as VS Code passes it to the factory. */
function sessionFor(
  configuration: vscode.DebugConfiguration,
  id = 'session-1',
) {
  return {
    id,
    configuration,
    workspaceFolder: { uri: { fsPath: '/repo' } },
  } as unknown as vscode.DebugSession
}

/** Starts the adapter of a registered launch through the host's factory and returns it. */
function startAdapter(
  fake: Awaited<ReturnType<typeof fakeLldbEditor>>,
  configuration: vscode.DebugConfiguration,
  id = 'session-1',
) {
  const descriptor = fake
    .factory()
    ?.createDebugAdapterDescriptor(
      sessionFor(configuration, id),
      undefined,
    ) as unknown as {
    implementation: vscode.DebugAdapter
  }
  return descriptor.implementation
}

/** Sends one request from the editor to the adapter. */
function sendRequest(
  adapter: vscode.DebugAdapter,
  seq: number,
  command: string,
  args?: unknown,
): void {
  adapter.handleMessage({ seq, type: 'request', command, arguments: args })
}

// protects=a launch carrying its registered token starts exactly one lldb-dap, with the trusted allowlisted environment (amendment A1); fails_when=the token does not start the adapter or the adapter gets the test's environment; no_claim=the real spawn
test('a launch with its registered token starts one lldb-dap with the allowlisted environment', async () => {
  // Arrange
  const fake = await fakeLldbEditor()
  const { expected } = expectedLaunch()
  const registered = fake.host.registerLaunch(expected)

  // Act
  startAdapter(fake, registered.configuration)

  // Assert
  assert.equal(fake.adapters.length, 1)
  assert.deepEqual(
    { ...fake.adapters[0]?.environment },
    { PATH: '/usr/bin:/bin' },
  )
  assert.equal(registered.getClaimed()?.sessionId, 'session-1')
  assert.equal(registered.getClaimed()?.adapterPid, 4100)
})

// protects=a token claims one launch only, so a replayed configuration cannot start a second debugger; fails_when=the token is not consumed; no_claim=VS Code's own session reuse
test('a token starts one launch only', async () => {
  // Arrange
  const fake = await fakeLldbEditor()
  const registered = fake.host.registerLaunch(expectedLaunch().expected)
  startAdapter(fake, registered.configuration)

  // Act
  const replay = () => startAdapter(fake, registered.configuration, 'session-2')

  // Assert
  assert.throws(replay, { message: NOT_FROM_LAUNCH_JSON })
  assert.equal(fake.adapters.length, 1)
})

// protects=a token not claimed within its lifetime is refused, so a late start of a cancelled run starts nothing; fails_when=the expiry is not checked; no_claim=the 30 s value
test('an expired token is refused', async () => {
  // Arrange
  const fake = await fakeLldbEditor()
  const registered = fake.host.registerLaunch(expectedLaunch().expected)
  fake.advanceTokenClock(30_001)

  // Act
  const late = () => startAdapter(fake, registered.configuration)

  // Assert
  assert.throws(late, {
    message: 'Codebook Rust debug launch token expired before startup.',
  })
  assert.equal(fake.adapters.length, 0)
})

// protects=a token Codebook never registered starts nothing; fails_when=any string token is accepted; no_claim=guessing a real token
test('an unknown token is refused', async () => {
  // Arrange
  const fake = await fakeLldbEditor()
  const registered = fake.host.registerLaunch(expectedLaunch().expected)

  // Act
  const forged = () =>
    startAdapter(fake, {
      ...registered.configuration,
      codebookRustOwner: 'not-a-token',
    })

  // Assert
  assert.throws(forged, { message: NOT_FROM_LAUNCH_JSON })
  assert.equal(fake.adapters.length, 0)
})

// protects=a session the editor starts after Codebook stopped its run (a cancelled or timed-out launch revoked the token) is refused with a sentence that says so, not the launch.json one (review F4); fails_when=a revoked token reads as a launch.json entry or starts a debugger; no_claim=how the editor shows the error
test('a launch whose run was stopped before its debugger started is refused saying so', async () => {
  // Arrange
  const fake = await fakeLldbEditor()
  const registered = fake.host.registerLaunch(expectedLaunch().expected)
  registered.revoke()

  // Act
  const late = () => startAdapter(fake, registered.configuration)

  // Assert
  assert.throws(late, {
    message:
      'This Codebook rust-test run was stopped before its debugger started; nothing ran. Start a new run from Codebook.',
  })
  assert.equal(fake.adapters.length, 0)
})

// protects=a revoked token is remembered for one token lifetime only, so the memory stays bounded and a later start of it reads as no Codebook launch (review F4); fails_when=revoked tokens are kept for ever; no_claim=the 30 s value
test('a revoked token past its lifetime is refused as a launch.json entry', async () => {
  // Arrange
  const fake = await fakeLldbEditor()
  const registered = fake.host.registerLaunch(expectedLaunch().expected)
  registered.revoke()
  fake.advanceTokenClock(30_001)

  // Act
  const late = () => startAdapter(fake, registered.configuration)

  // Assert
  assert.throws(late, { message: NOT_FROM_LAUNCH_JSON })
  assert.equal(fake.adapters.length, 0)
})

// protects=a launch.json configuration of the codebook-lldb type without a token starts no debugger; fails_when=a configuration without the owner field is accepted; no_claim=how the editor shows the refusal
test('a launch.json configuration without a token is refused', async () => {
  // Arrange
  const fake = await fakeLldbEditor()

  // Act
  const fromLaunchJson = () =>
    startAdapter(fake, {
      type: 'codebook-lldb',
      name: 'my debug',
      request: 'launch',
      program: '/repo/target/debug/deps/pantry_types-1a2b3c',
    })

  // Assert
  assert.throws(fromLaunchJson, { message: NOT_FROM_LAUNCH_JSON })
  assert.equal(fake.adapters.length, 0)
})

/** Each launch field a resolver could add, with its value: the registered configuration carries none of them (the sealed `launch` sends them to lldb-dap), so any of them is a property Codebook never registered. */
const ADDED_LAUNCH_FIELDS: Array<[string, unknown]> = [
  ['program', '/bin/sh'],
  ['args', ['--include-ignored']],
  ['cwd', '/tmp'],
  [
    'env',
    {
      PATH: '/usr/bin:/bin',
      RUST_MIN_STACK: '16777216',
      DYLD_INSERT_LIBRARIES: '/tmp/x.dylib',
    },
  ],
  ['initCommands', ['platform shell touch /tmp/owned']],
]

for (const [field, addedValue] of ADDED_LAUNCH_FIELDS)
  // protects=the configuration check refuses a configuration that carries a launch field beyond the session's identity (a resolver, a provider added it), by name, and starts no debugger; fails_when=that field joins the allowlist again; no_claim=fields VS Code adds itself
  test(`a launch configuration carrying ${field} is refused naming it`, async () => {
    // Arrange
    const fake = await fakeLldbEditor()
    const registered = fake.host.registerLaunch(expectedLaunch().expected)

    // Act
    const added = () =>
      startAdapter(fake, { ...registered.configuration, [field]: addedValue })

    // Assert
    assert.throws(added, {
      message: `Unexpected codebook-lldb launch property "${field}" was refused.`,
    })
    assert.equal(fake.adapters.length, 0)
  })

/** Each identity field a resolver could change, with its changed value. */
const CHANGED_FIELDS: Array<[string, unknown]> = [
  // Value: protects=a resolver that sets the session to open the Debug Console is refused, so the bottom panel stays closed during a Rust run (frozen falsifier of Issue 443); fails_when=the console option is dropped from the comparison; why_new=no row changed it; seam=none; no_claim=how the editor opens the panel
  ['internalConsoleOptions', 'openOnSessionStart'],
]

for (const [field, changedValue] of CHANGED_FIELDS)
  // protects=the immutable launch check refuses a configuration whose field was changed after registration (a resolver, a provider), and starts no debugger; fails_when=that field's comparison is dropped; no_claim=fields VS Code adds itself
  test(`a launch whose ${field} changed after registration is refused`, async () => {
    // Arrange
    const fake = await fakeLldbEditor()
    const registered = fake.host.registerLaunch(expectedLaunch().expected)

    // Act
    const changed = () =>
      startAdapter(fake, { ...registered.configuration, [field]: changedValue })

    // Assert
    assert.throws(changed, {
      message:
        'codebook-lldb launch configuration did not match the registered Codebook rust-test launch.',
    })
    assert.equal(fake.adapters.length, 0)
  })

// Value: protects=a token is bound to the workspace Codebook registered it for, so a session the editor starts for it in another workspace folder is refused and starts no lldb-dap (Codex plan review P0, workspace-bound token); fails_when=the comparison of the session's workspace folder with the registered workspace is dropped; why_new=every other test starts the session in the registered folder; seam=none; no_claim=multi-root windows of a real editor
test('a launch from another workspace folder is refused', async () => {
  // Arrange
  const fake = await fakeLldbEditor()
  const registered = fake.host.registerLaunch(expectedLaunch().expected)
  const sessionInOtherFolder = {
    id: 'session-1',
    configuration: registered.configuration,
    workspaceFolder: { uri: { fsPath: '/other-repo' } },
  } as unknown as vscode.DebugSession

  // Act
  const elsewhere = () =>
    fake
      .factory()
      ?.createDebugAdapterDescriptor(sessionInOtherFolder, undefined)

  // Assert
  assert.throws(elsewhere, {
    message:
      'codebook-lldb launch workspace did not match the registered Codebook workspace.',
  })
  assert.equal(fake.adapters.length, 0)
  assert.equal(registered.getClaimed(), undefined)
})

// protects=a configuration with a property Codebook never registers (an LLDB option) is refused by name; fails_when=extra keys pass the allowlist; no_claim=VS Code's own internal keys (they are allowed)
test('a launch with an extra property is refused naming it', async () => {
  // Arrange
  const fake = await fakeLldbEditor()
  const registered = fake.host.registerLaunch(expectedLaunch().expected)

  // Act
  const extended = () =>
    startAdapter(fake, { ...registered.configuration, stopOnEntry: true })

  // Assert
  assert.throws(extended, {
    message:
      'Unexpected codebook-lldb launch property "stopOnEntry" was refused.',
  })
})

// protects=the `launch` request that reaches lldb-dap carries the registered program, arguments, folder, environment and init commands even when the editor's request differs; fails_when=the editor's arguments are forwarded; no_claim=other requests' arguments
test('the launch reaching lldb-dap carries the registered values whatever the editor sent', async () => {
  // Arrange
  const fake = await fakeLldbEditor()
  const { expected } = expectedLaunch()
  const adapter = startAdapter(
    fake,
    fake.host.registerLaunch(expected).configuration,
  )

  // Act
  sendRequest(adapter, 2, 'launch', {
    program: '/bin/sh',
    args: ['-c', 'id'],
    stopOnEntry: true,
  })

  // Assert
  const launch = fake.adapters[0]?.requests.find(
    (request) => request.command === 'launch',
  )
  assert.deepEqual(launch?.arguments, {
    program: '/repo/target/debug/deps/pantry_types-1a2b3c',
    args: [
      '--exact',
      'near_misses::tests::nearest_label_finds_typo',
      '--nocapture',
      '--test-threads=1',
    ],
    cwd: '/repo/crates/types',
    env: { PATH: '/usr/bin:/bin', RUST_MIN_STACK: '16777216' },
    initCommands: [
      'command script import "/rust/lib/rustlib/etc/lldb_lookup.py"',
    ],
  })
})

/** A test runner's launch that names the library with the code; the file exists, because an adapter refuses a changed one. */
async function launchWithTestBundle(fileName: string) {
  const folder = await realpath(
    await mkdtemp(join(tmpdir(), 'codebook-bundle-')),
  )
  const path = join(folder, fileName)
  await writeFile(path, 'library')
  const identity = readFileIdentity(path)
  assert.ok(identity)
  return {
    folder,
    path,
    ...expectedLaunch({ testBundle: { path, identity }, initCommands: [] }),
  }
}

// Protects from: every stop in a package's code reads as unbound, because the debugger learns of the test bundle only once the runner loads it.
test('a launch with a test bundle names it to lldb-dap once the program exists, its path quoted', async (context) => {
  // Arrange
  const fake = await fakeLldbEditor()
  const { expected, folder, path } = await launchWithTestBundle('Price "Tests"')
  context.after(() => removeTestFolder(folder))
  const adapter = startAdapter(
    fake,
    fake.host.registerLaunch(expected).configuration,
  )

  // Act
  sendRequest(adapter, 2, 'launch')

  // Assert
  const launch = fake.adapters[0]?.requests.find(
    (request) => request.command === 'launch',
  )
  assert.deepEqual(
    (launch?.arguments as { postRunCommands?: string[] }).postRunCommands,
    [`target modules add "${path.replaceAll('"', '\\"')}"`],
  )
})

// Protects from: the debugger shows the code of another build than the one Codebook made and checked.
test('a test bundle that changed after its build is never launched', async (context) => {
  // Arrange
  const fake = await fakeLldbEditor()
  const notices: string[] = []
  const { expected, folder, path } = await launchWithTestBundle('PriceTests')
  context.after(() => removeTestFolder(folder))
  const adapter = startAdapter(
    fake,
    fake.host.registerLaunch({
      ...expected,
      onGateNotice: ({ kind }) => notices.push(kind),
    }).configuration,
  )
  await writeFile(path, 'another library')

  // Act
  sendRequest(adapter, 2, 'launch')

  // Assert
  assert.deepEqual(notices, ['binary-changed'])
  assert.equal(fake.adapters[0]?.commands().includes('launch'), false)
})

// Protects from: a stop in a library that is not loaded yet refuses the run, or a stop without a statement of its own is taken for a good one.
test('a stop whose place in the test bundle is known counts as bound before the library is loaded, and a line without code or of a macro does not', () => {
  // Arrange
  const pending = '0xFFFFFFFFFFFFFFFF'
  const answer = {
    seq: 7,
    type: 'response',
    request_seq: 4,
    command: 'setBreakpoints',
    success: true,
    body: {
      breakpoints: [
        { id: 1, line: 14, column: 18, instructionReference: pending },
        { id: 2, line: 40, message: 'unresolved' },
        { id: 3, line: 21, instructionReference: pending },
      ].map((breakpoint) => ({ ...breakpoint, verified: false })),
    },
  } satisfies DebugProtocol.SetBreakpointsResponse
  const changed = {
    seq: 8,
    type: 'event',
    event: 'breakpoint',
    body: {
      reason: 'changed',
      breakpoint: {
        id: 1,
        line: 14,
        column: 18,
        instructionReference: pending,
        verified: false,
      },
    },
  } satisfies DebugProtocol.BreakpointEvent
  const output = {
    seq: 9,
    type: 'event',
    event: 'output',
    body: { output: 'x' },
  } satisfies DebugProtocol.OutputEvent

  // Act
  const answered = withLocatedBreakpoints(answer)
  const told = withLocatedBreakpoints(changed)

  // Assert
  assert.deepEqual(
    (answered as DebugProtocol.SetBreakpointsResponse).body.breakpoints.map(
      ({ id, verified }) => [id, verified],
    ),
    [
      [1, true],
      [2, false],
      [3, false],
    ],
  )
  assert.equal(
    (told as DebugProtocol.BreakpointEvent).body.breakpoint.verified,
    true,
  )
  assert.equal(withLocatedBreakpoints(output), output)
})

/** The file of the one declared stop the adapter tests name. */
const STOP_FILE = '/repo/crates/types/src/near_misses.rs'

/**
 * Makes a fake `lldb-dap` take each `setBreakpoints` without answering it until `release` is called.
 * @returns The answers held so far, each sent when called.
 */
function holdSetBreakpointsAnswers(
  dap: Awaited<ReturnType<typeof fakeLldbEditor>>['adapters'][number],
): Array<() => void> {
  const held: Array<() => void> = []
  const answer = dap.writeStdin.bind(dap)
  dap.writeStdin = (frame: Buffer): void => {
    if (frame.toString('utf8').includes('"command":"setBreakpoints"'))
      held.push(() => answer(frame))
    else answer(frame)
  }
  return held
}

// protects=configurationDone, which lets the test run, reaches lldb-dap only once every setBreakpoints the adapter forwarded is answered, so the release is decided on breakpoint traffic that stopped moving (review pass 2, codex-structured-p2 P1-6); fails_when=it is forwarded while a setBreakpoints answer is outstanding; no_claim=the binding rule itself (debugger tests)
test('configurationDone waits until every setBreakpoints is answered before it reaches lldb-dap', async () => {
  // Arrange
  const fake = await fakeLldbEditor()
  const { expected } = expectedLaunch()
  const adapter = startAdapter(
    fake,
    fake.host.registerLaunch(expected).configuration,
  )
  const dap = fake.adapters[0]!
  const heldAnswers = holdSetBreakpointsAnswers(dap)
  sendRequest(adapter, 4, 'setBreakpoints', {
    source: { path: STOP_FILE },
    breakpoints: [{ line: 18 }],
  })

  // Act
  sendRequest(adapter, 5, 'configurationDone')
  const heldBeforeAnswer = !dap.commands().includes('configurationDone')
  for (const release of heldAnswers.splice(0)) release()

  // Assert
  assert.equal(heldBeforeAnswer, true)
  assert.equal(dap.commands().at(-1), 'configurationDone')
})

// protects=a refused configurationDone is answered to the editor with a DAP error response for that request, and never reaches lldb-dap, when a declared stop is not bound (amendment F4); fails_when=the request is dropped silently or forwarded; no_claim=how the editor shows the error
test('a refused configurationDone is answered with an error response', async () => {
  // Arrange
  const fake = await fakeLldbEditor()
  const { expected } = expectedLaunch({
    declaredStops: [{ index: 0, realPath: STOP_FILE, line: 18 }],
  })
  const adapter = startAdapter(
    fake,
    fake.host.registerLaunch(expected).configuration,
  )
  const answers: DebugProtocol.ProtocolMessage[] = []
  adapter.onDidSendMessage((message) =>
    answers.push(message as DebugProtocol.ProtocolMessage),
  )

  // Act
  sendRequest(adapter, 7, 'configurationDone')
  await waitUntil(() => answers.length === 1, 'the error response', 2_000)

  // Assert
  assert.deepEqual(
    { ...answers[0] },
    {
      seq: 0,
      type: 'response',
      request_seq: 7,
      command: 'configurationDone',
      success: false,
      message: 'Codebook did not start the test; the Codebook run says why.',
    },
  )
  assert.equal(
    fake.adapters[0]?.commands().includes('configurationDone'),
    false,
  )
})

// protects=a held configurationDone whose last setBreakpoints answer arrives after the owner admitted a stop never releases the test: the held request is answered with an error instead (amendment F4); fails_when=only `disposed` is checked before forwarding; no_claim=a stop admitted after the request was forwarded
test('a configurationDone held while a stop was admitted is refused', async () => {
  // Arrange
  const fake = await fakeLldbEditor()
  let isStopAdmitted = false
  const { expected } = expectedLaunch({
    isStopAdmitted: () => isStopAdmitted,
  })
  const adapter = startAdapter(
    fake,
    fake.host.registerLaunch(expected).configuration,
  )
  const dap = fake.adapters[0]!
  const heldAnswers = holdSetBreakpointsAnswers(dap)
  const answers: DebugProtocol.Response[] = []
  adapter.onDidSendMessage((message) => {
    const response = message as DebugProtocol.Response
    if (response.command === 'configurationDone') answers.push(response)
  })
  sendRequest(adapter, 7, 'setBreakpoints', {
    source: { path: STOP_FILE },
    breakpoints: [{ line: 18 }],
  })
  sendRequest(adapter, 8, 'configurationDone')

  // Act
  isStopAdmitted = true
  for (const release of heldAnswers.splice(0)) release()

  // Assert
  assert.equal(dap.commands().includes('configurationDone'), false)
  assert.equal(answers.length, 1)
  assert.equal(answers[0]?.success, false)
})

for (const command of ['restart', 'attach'])
  // protects=the editor's Restart button (lldb-dap advertises supportsRestartRequest) or an attach never reaches lldb-dap, which would start a second test process the run never registered; the editor gets an error response for its request (review F3); fails_when=the request is forwarded; no_claim=how the editor shows the error
  test(`the editor's ${command} request is answered with an error and never reaches lldb-dap`, async () => {
    // Arrange
    const fake = await fakeLldbEditor()
    const adapter = startAdapter(
      fake,
      fake.host.registerLaunch(expectedLaunch().expected).configuration,
    )
    const answers: DebugProtocol.ProtocolMessage[] = []
    adapter.onDidSendMessage((message) =>
      answers.push(message as DebugProtocol.ProtocolMessage),
    )

    // Act
    sendRequest(adapter, 11, command, {
      arguments: { program: '/repo/target/debug/deps/pantry_types-1a2b3c' },
    })

    // Assert
    assert.deepEqual(
      answers.map((answer) => ({ ...answer })),
      [
        {
          seq: 0,
          type: 'response',
          request_seq: 11,
          command,
          success: false,
          message:
            'Codebook runs the test once; start a new Codebook run to run it again.',
        },
      ],
    )
    assert.deepEqual(fake.adapters[0]?.requests, [])
  })

// protects=a resume that Codebook asked for shows in the editor, which did not send the request itself: the event lldb-dap sends for it reaches the editor; fails_when=the adapter keeps `continued` to itself, so the editor shows the last pause until the next one; no_claim=that lldb-dap sends it (its version 21 does for every run on)
test('the editor is told by the event of lldb-dap that a Rust or Swift program runs on', async () => {
  // Arrange
  const fake = await fakeLldbEditor()
  const { expected } = expectedLaunch()
  const adapter = startAdapter(
    fake,
    fake.host.registerLaunch(expected).configuration,
  )
  const told: string[] = []
  adapter.onDidSendMessage((message) => {
    if ('event' in message) told.push(String(message.event))
  })
  const dap = fake.adapters[0]!
  dap.event('stopped', { reason: 'breakpoint', threadId: 1 })

  // Act
  dap.event('continued', { threadId: 1, allThreadsContinued: true })

  // Assert
  assert.deepEqual(told, ['stopped', 'continued'])
})

// protects=DAP messages split across stdout chunks, and two joined in one chunk, each reach the owner whole and in order; fails_when=framing assumes one message per chunk; no_claim=the OS's chunk sizes
test('messages split across chunks or joined in one chunk arrive whole', async () => {
  // Arrange
  const fake = await fakeLldbEditor()
  const { expected, owner } = expectedLaunch()
  startAdapter(fake, fake.host.registerLaunch(expected).configuration)
  const dap = fake.adapters[0]!
  const output = dapFrame({
    seq: 1,
    type: 'event',
    event: 'output',
    body: { category: 'stdout', output: 'running 1 test\n' },
  })
  const exited = dapFrame({
    seq: 2,
    type: 'event',
    event: 'exited',
    body: { exitCode: 0 },
  })
  const both = Buffer.concat([output, exited])

  // Act
  dap.writeRaw(both.subarray(0, 10))
  dap.writeRaw(both.subarray(10, output.length + 5))
  dap.writeRaw(both.subarray(output.length + 5))

  // Assert
  assert.deepEqual(
    owner.events.map((event) => event.event),
    ['output', 'exited'],
  )
  assert.deepEqual(owner.protocolFailures, [])
})

// protects=a header without a readable Content-Length fails the stream once and nothing after it is read, since a session that lost a message can only hang (A2); fails_when=the header is skipped and reading goes on; no_claim=recovery of the stream
test('a header without a readable length fails the stream and stops reading', async () => {
  // Arrange
  const fake = await fakeLldbEditor()
  const { expected, owner } = expectedLaunch()
  startAdapter(fake, fake.host.registerLaunch(expected).configuration)
  const dap = fake.adapters[0]!

  // Act
  dap.writeRaw(Buffer.from('Content-Type: application/json\r\n\r\n'))
  dap.writeRaw(dapFrame({ seq: 3, type: 'event', event: 'terminated' }))

  // Assert
  assert.deepEqual(owner.protocolFailures, [
    'lldb-dap sent a message header without a readable length',
  ])
  assert.deepEqual(owner.events, [])
})

// protects=a message declared longer than the buffer bound fails the stream instead of being dropped (A2); fails_when=the oversized message is skipped silently; no_claim=the 16 MiB value
test('a message longer than the buffer bound fails the stream', async () => {
  // Arrange
  const fake = await fakeLldbEditor()
  const { expected, owner } = expectedLaunch()
  startAdapter(fake, fake.host.registerLaunch(expected).configuration)

  // Act
  fake.adapters[0]!.writeRaw(
    Buffer.from(`Content-Length: ${17 * 1024 * 1024}\r\n\r\n{`),
  )

  // Assert
  assert.deepEqual(owner.protocolFailures, [
    'lldb-dap sent a message longer than the 16777216 bytes Codebook reads',
  ])
})

// protects=a message body that is not JSON fails the stream instead of being dropped (A2); fails_when=a JSON error is swallowed; no_claim=JSON that parses but is no DAP message
test('a message body that is not JSON fails the stream', async () => {
  // Arrange
  const fake = await fakeLldbEditor()
  const { expected, owner } = expectedLaunch()
  startAdapter(fake, fake.host.registerLaunch(expected).configuration)

  // Act
  fake.adapters[0]!.writeRaw(Buffer.from('Content-Length: 5\r\n\r\nnope}'))

  // Assert
  assert.deepEqual(owner.protocolFailures, [
    'lldb-dap sent a message that is not JSON',
  ])
})

for (const body of ['null', '42', '[]'])
  // protects=a message body that parses as JSON but is no object fails the stream once, instead of throwing a TypeError inside the stdout listener (an uncaught exception in the extension host) or reaching the owner as a message (review F8); fails_when=the parsed value's `type` is read unchecked; no_claim=objects that are no DAP message
  test(`a message body of JSON ${body} fails the stream`, async () => {
    // Arrange
    const fake = await fakeLldbEditor()
    const { expected, owner } = expectedLaunch()
    startAdapter(fake, fake.host.registerLaunch(expected).configuration)
    const frame = Buffer.from(`Content-Length: ${body.length}\r\n\r\n${body}`)

    // Act
    fake.adapters[0]!.writeRaw(frame)

    // Assert
    assert.deepEqual(owner.protocolFailures, [
      'lldb-dap sent a message that is not a JSON object',
    ])
    assert.deepEqual(owner.events, [])
  })

// protects=deactivation ends every adapter the host started that still runs (SIGTERM to its own group) and leaves the exited ones alone (amendment F3); fails_when=dispose only forgets pending tokens; no_claim=a hard extension-host exit
test('deactivation ends every adapter still running', async () => {
  // Arrange
  const fake = await fakeLldbEditor()
  startAdapter(
    fake,
    fake.host.registerLaunch(expectedLaunch().expected).configuration,
    'session-1',
  )
  startAdapter(
    fake,
    fake.host.registerLaunch(expectedLaunch().expected).configuration,
    'session-2',
  )
  const [exitedAdapter, runningAdapter] = fake.adapters
  exitedAdapter!.exit(0)

  // Act
  fake.host.dispose()

  // Assert
  assert.deepEqual(exitedAdapter!.signals, [])
  assert.deepEqual(runningAdapter!.signals, ['SIGTERM'])
})

// protects=deactivation signals an lldb-dap that outlived the editor's dispose (its first SIGTERM) again, since the adapter stays in the host's list until its process exits (review F7); fails_when=a disposed adapter's dispose returns before signalling; no_claim=an lldb-dap that ignores SIGTERM for good (the run's stop sends SIGKILL)
test('deactivation signals again an lldb-dap that outlived the editor dispose', async () => {
  // Arrange
  const fake = await fakeLldbEditor({ endsOn: 'never' })
  const adapter = startAdapter(
    fake,
    fake.host.registerLaunch(expectedLaunch().expected).configuration,
  )
  adapter.dispose()

  // Act
  fake.host.dispose()

  // Assert
  assert.deepEqual(fake.adapters[0]?.signals, ['SIGTERM', 'SIGTERM'])
})

// protects=a write to an lldb-dap that closed its input (EPIPE) does not throw in the extension host, since its stdin has an error listener (A2); fails_when=the listener is removed and the EPIPE surfaces as an uncaught exception; no_claim=lldb-dap itself (a shell script stands in)
test(
  'a write to an lldb-dap that closed its input does not throw',
  { skip: process.platform === 'win32' },
  async (context) => {
    // Arrange
    const fake = await fakeLldbEditor()
    const folder = await realpath(
      await mkdtemp(join(tmpdir(), 'codebook-lldb-stand-in-')),
    )
    context.after(() => removeTestFolder(folder))
    const standIn = join(folder, 'lldb-dap')
    await writeFile(standIn, '#!/bin/sh\nexec 0<&-\necho ready\nsleep 0.3\n')
    await chmod(standIn, 0o755)
    const adapterProcess = fake.adapterModule.spawnLldbDapProcess(standIn, {
      PATH: '/usr/bin:/bin',
    })
    let stdout = ''
    adapterProcess.onStdout((chunk) => (stdout += chunk.toString()))
    await waitUntil(
      () => stdout.includes('ready'),
      'the stand-in closed its input',
      5_000,
    )

    // Act
    adapterProcess.writeStdin(Buffer.alloc(1024 * 1024, 'x'))
    await waitUntil(
      () => adapterProcess.isTreeGone(),
      'the stand-in exited',
      5_000,
    )

    // Assert
    assert.equal(adapterProcess.isTreeGone(), true)
  },
)
