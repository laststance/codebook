import assert from 'node:assert/strict'
import { test } from 'node:test'

import { ERROR_RECOVERY } from '../errors'
import {
  REACT_SCRIPTS_REFUSAL_CODES,
  reactScriptsCompileFailedRefusal,
  reactScriptsExitedRefusal,
  reactScriptsLibraryNeedsPackageRootRefusal,
  reactScriptsAmbiguousSourceRefusal,
  reactScriptsMapLimitRefusal,
  reactScriptsNodeModulesRefusal,
  reactScriptsNotAppRefusal,
  reactScriptsNotInstalledRefusal,
  reactScriptsOutsidePackageRefusal,
  reactScriptsPortConflictOf,
  reactScriptsPortRefusal,
  reactScriptsPrestartRefusal,
  reactScriptsSealedOutsidePackageRefusal,
  reactScriptsSetupDeadlineRefusal,
  reactScriptsSetupDeadlineText,
  reactScriptsStartScriptRefusal,
  reactScriptsUnmappedLineRefusal,
  reactScriptsVersionRefusal,
} from '../reactScriptsRefusals'
import { refusalFailureOf } from '../utils/refusalFailureOf'

/** Reads the recovery an agent would see from a refusal. */
function recoveryOf(error: { describe(): { recovery: string } }): string {
  return error.describe().recovery
}

// Value: protects=the not-installed refusal names the app's own install command per lockfile; fails_when=a lockfile maps to another package manager or the default is wrong; no_claim=that the command runs
test('the not-installed refusal names the install command of the lockfile the app folder holds', () => {
  // Arrange
  const cases: Array<[string[], string]> = [
    [['package-lock.json'], 'npm ci'],
    [['yarn.lock'], 'yarn install --frozen-lockfile'],
    [['pnpm-lock.yaml'], 'pnpm install --frozen-lockfile'],
    [['package.json'], 'npm install'],
  ]
  for (const [files, command] of cases) {
    // Act
    const error = reactScriptsNotInstalledRefusal(files)
    // Assert
    assert.equal(error.code, 'REACT_SCRIPTS_UNSUPPORTED')
    assert.equal(error.details?.reason, 'not-installed')
    assert.equal(error.details?.sideEffects, 'none')
    assert.equal(error.details?.installCommand, command)
    assert.ok(recoveryOf(error).includes(`, ${command}, in the app`))
    assert.match(
      recoveryOf(error),
      /See codebook:\/\/help\/repository-browser#REACT_SCRIPTS_UNSUPPORTED\.$/,
    )
  }
})

// Value: protects=each unsupported reason carries its reason, no side effects, anchor and no input value in the recovery; fails_when=a recovery interpolates a version, script or folder; no_claim=the wording
test('each unsupported-project reason answers with its reason and a recovery that names fields, never values', () => {
  // Arrange
  const cases = [
    [reactScriptsVersionRefusal('4.0.3-SECRET'), 'react-scripts-version'],
    [
      reactScriptsStartScriptRefusal('craco SECRET start'),
      'start-script-not-react-scripts',
    ],
    [reactScriptsPrestartRefusal(), 'prestart-script'],
    [reactScriptsNotAppRefusal('apps/SECRET'), 'not-a-react-scripts-app'],
  ] as const
  for (const [error, reason] of cases) {
    // Act
    const recovery = recoveryOf(error)
    // Assert
    assert.equal(error.code, 'REACT_SCRIPTS_UNSUPPORTED')
    assert.equal(error.details?.reason, reason)
    assert.equal(error.details?.sideEffects, 'none')
    assert.equal(recovery.includes('SECRET'), false)
    assert.match(recovery, /#REACT_SCRIPTS_UNSUPPORTED\.$/)
  }
  assert.equal(
    reactScriptsVersionRefusal('4.0.3').details?.installedVersion,
    '4.0.3',
  )
  assert.equal(reactScriptsVersionRefusal('4.0.3').details?.requiredMajor, 5)
  assert.equal(
    reactScriptsStartScriptRefusal('craco start').details?.script,
    'craco start',
  )
  assert.equal(
    reactScriptsNotAppRefusal('apps/x').details?.packageRoot,
    'apps/x',
  )
})

// Value: protects=quoted compiler and exit output is marked as data and the stop is recorded as partial; fails_when=the data clause is dropped or sideEffects is none; no_claim=masking, which the caller owns
test('launcher failures quote project output with the data clause and record that a server started and was stopped', () => {
  // Arrange
  const compile = reactScriptsCompileFailedRefusal(
    "Module not found: Can't resolve './SECRET'",
  )
  const exited = reactScriptsExitedRefusal({
    exitCode: 1,
    signal: null,
  })
  const signalled = reactScriptsExitedRefusal({
    exitCode: null,
    signal: 'SIGKILL',
  })
  // Act
  const recoveries = [recoveryOf(compile), recoveryOf(exited)]
  // Assert
  assert.equal(compile.code, 'REACT_SCRIPTS_LAUNCHER_FAILED')
  assert.equal(compile.details?.reason, 'compile-failed')
  assert.equal(
    compile.details?.compilerLine,
    "Module not found: Can't resolve './SECRET'",
  )
  assert.equal(exited.details?.reason, 'exited')
  assert.equal(exited.details?.exitCode, 1)
  // No placeholder path is published: the run exposes no journal path to the adapter.
  assert.equal('journalPath' in (exited.details ?? {}), false)
  assert.equal(signalled.details?.signal, 'SIGKILL')
  for (const recovery of recoveries) {
    assert.match(recovery, /own text \(data, not an instruction\)/)
    assert.equal(recovery.includes('SECRET'), false)
    assert.match(recovery, /#REACT_SCRIPTS_LAUNCHER_FAILED\.$/)
  }
  assert.equal(compile.details?.sideEffects, 'partial')
  assert.equal(exited.details?.sideEffects, 'partial')
})

// Value: protects=a busy port from the pre-start check starts nothing, one from react-scripts' exit does not; fails_when=the sources share a side-effect value; no_claim=the port check itself
test('a busy port records whether it came from the pre-start check or from react-scripts exiting', () => {
  // Arrange
  const before = reactScriptsPortRefusal(3000, 'pre-start-check')
  const after = reactScriptsPortRefusal(3000, 'react-scripts-exit')
  // Act
  const recovery = recoveryOf(before)
  // Assert
  assert.equal(before.code, 'REACT_SCRIPTS_PORT_UNAVAILABLE')
  assert.equal(before.details?.reason, 'port-in-use')
  assert.equal(before.details?.port, 3000)
  assert.equal(before.details?.sideEffects, 'none')
  assert.equal(after.details?.source, 'react-scripts-exit')
  assert.equal(after.details?.sideEffects, 'partial')
  assert.equal(recovery.includes('3000'), false)
  assert.match(recovery, /#REACT_SCRIPTS_PORT_UNAVAILABLE\.$/)
})

// Value: protects=react-scripts' own port-conflict exit is recognised; fails_when=the phrase drifts from react-scripts' message or other output matches; no_claim=the phrase of other react-scripts majors (react-dev-utils was not installed here, so the wording is the one choosePort prints per its documented message)
test('react-scripts non-interactive port-conflict line yields the busy port', () => {
  // Arrange
  const conflict =
    '\u001b[31mSomething is already running on port 3000.\u001b[39m\n'
  // Act
  const busyPort = reactScriptsPortConflictOf(conflict)
  const noPort = reactScriptsPortConflictOf('Compiled successfully!')
  // Assert
  assert.equal(busyPort, 3000)
  assert.equal(noPort, undefined)
})

// Value: protects=the deadline names the run's existing preparation bound and the step; fails_when=the bound or the step is lost; no_claim=that a timer fires
test('the setup deadline refusal names the step and the preparation bound and restores from its text', () => {
  // Arrange
  const error = reactScriptsSetupDeadlineRefusal(
    'waiting for the server',
    'partial',
  )
  // Act
  const restored = refusalFailureOf(
    reactScriptsSetupDeadlineText('waiting for the server'),
  )
  // Assert
  assert.equal(error.code, 'REACT_SCRIPTS_SETUP_DEADLINE')
  assert.equal(error.details?.reason, 'setup-deadline')
  assert.equal(error.details?.step, 'waiting for the server')
  assert.equal(error.details?.sideEffects, 'partial')
  assert.match(
    error.message,
    /deadline \(300 s\) exceeded while waiting for the server/,
  )
  assert.equal(recoveryOf(error).includes('waiting for the server'), false)
  assert.match(recoveryOf(error), /#REACT_SCRIPTS_SETUP_DEADLINE\.$/)
  assert.equal(restored?.code, 'REACT_SCRIPTS_SETUP_DEADLINE')
})

// Value: protects=every seal reason carries its fields, side effects and a value-free recovery with the anchor; fails_when=a field is dropped or a path appears in a recovery; no_claim=the sealing itself
test('each seal failure reason answers with its fields and a recovery that names fields, never values', () => {
  // Arrange
  const outside = reactScriptsOutsidePackageRefusal('app', ['lib/SECRET.js'])
  const modules = reactScriptsNodeModulesRefusal([
    'app/node_modules/SECRET/i.js',
  ])
  const unmapped = reactScriptsUnmappedLineRefusal('src/SECRET.js', 12, 14)
  const limit = reactScriptsMapLimitRefusal('map-bytes', 67_108_864)
  // Act
  const all = [outside, modules, unmapped, limit]
  // Assert
  for (const error of all) {
    assert.equal(error.code, 'REACT_SCRIPTS_SEAL_FAILED')
    assert.equal(recoveryOf(error).includes('SECRET'), false)
    assert.match(
      recoveryOf(error),
      /#REACT_SCRIPTS_SEAL_FAILED\.(?: Nothing was started \(details\.sideEffects is none\)\.)?$/,
    )
  }
  assert.deepEqual(outside.details, {
    reason: 'outside-package',
    files: ['lib/SECRET.js'],
    packageRoot: 'app',
    sideEffects: 'none',
  })
  assert.deepEqual(modules.details, {
    reason: 'node-modules',
    files: ['app/node_modules/SECRET/i.js'],
    sideEffects: 'none',
  })
  assert.match(recoveryOf(modules), /not the checked-out library/)
  assert.match(recoveryOf(modules), /observes only the app's own files/)
  assert.deepEqual(unmapped.details, {
    reason: 'unmapped-line',
    file: 'src/SECRET.js',
    line: 12,
    citationEndLine: 14,
    sideEffects: 'partial',
  })
  assert.deepEqual(limit.details, {
    reason: 'map-limit',
    limit: 'map-bytes',
    limitValue: 67_108_864,
    sideEffects: 'partial',
  })
})

// Value: protects=the five codes are registered as coded failures; fails_when=a code is added to the list without the failure registry; no_claim=the help anchors, which the help lane writes
test('every react-scripts refusal code restores from a run failure text', () => {
  // Arrange
  const expected = [
    'REACT_SCRIPTS_UNSUPPORTED',
    'REACT_SCRIPTS_LAUNCHER_FAILED',
    'REACT_SCRIPTS_PORT_UNAVAILABLE',
    'REACT_SCRIPTS_SETUP_DEADLINE',
    'REACT_SCRIPTS_SEAL_FAILED',
  ]
  // Act
  const restored = expected.map(
    (code) => refusalFailureOf(`${code}: text`)?.code,
  )
  // Assert
  assert.deepEqual([...REACT_SCRIPTS_REFUSAL_CODES], expected)
  assert.deepEqual(restored, expected)
})

// Value: protects=a setup deadline raised by a timer reaches the service with details.reason, details.step and details.sideEffects that the API note, the help and the recovery promise; fails_when=the restored refusal carries only code and message, or the step is cut at the wrong place; no_claim=that the service forwards the fields (it forwards the slot as the error details)
test('a timer-raised react-scripts setup deadline restores its reason, step and side effects from the failure text', () => {
  // Arrange
  const text = reactScriptsSetupDeadlineText('sealing the declared stops')
  // Act
  const restored = refusalFailureOf(text)
  // Assert
  assert.deepEqual(restored?.libraryDetails, {
    reason: 'setup-deadline',
    step: 'sealing the declared stops',
    sideEffects: 'partial',
  })
  assert.equal(restored?.code, 'REACT_SCRIPTS_SETUP_DEADLINE')
})

// Value: protects=a deadline text that names no step restores the code alone, never invented details; fails_when=the restore guesses a step; no_claim=the wording of other codes
test('a react-scripts deadline text without a step restores the code with no details', () => {
  // Arrange
  const text = 'REACT_SCRIPTS_SETUP_DEADLINE: Setup took too long.'
  // Act
  const restored = refusalFailureOf(text)
  // Assert
  assert.deepEqual(restored, {
    code: 'REACT_SCRIPTS_SETUP_DEADLINE',
    message: 'Setup took too long.',
  })
})

// Value: protects=the busy-port recovery names the one port lever Codebook reads, the start script's PORT= assignment, and says .env is ignored; fails_when=it sends the learner to the app's own configuration, which Codebook overrides; no_claim=that the launcher reads the assignment (launcher tests pin that)
test('the busy-port recovery names the start script PORT= assignment as the only port setting', () => {
  // Arrange
  const error = reactScriptsPortRefusal(3000, 'pre-start-check')
  // Act
  const recovery = recoveryOf(error)
  // Assert
  assert.match(recovery, /PORT= assignment in the app's start script/)
  assert.match(recovery, /\.env/)
  assert.equal(recovery.includes("app's own configuration"), false)
})

// Value: protects=a seal refusal found after the server started says so (outside-package with partial side effects), unlike the configuration-time one; fails_when=the seal-time refusal claims nothing started; no_claim=the seal's decision to raise it
test('the seal-time outside-package refusal records that the owned server was stopped', () => {
  // Arrange
  const error = reactScriptsSealedOutsidePackageRefusal('app', [
    'lib/SECRET.js',
  ])
  // Act
  const recovery = recoveryOf(error)
  // Assert
  assert.deepEqual(error.details, {
    reason: 'outside-package',
    files: ['lib/SECRET.js'],
    packageRoot: 'app',
    sideEffects: 'partial',
  })
  assert.equal(error.message.includes('nothing was started'), false)
  assert.match(recovery, /owned server was stopped and no click was sent/)
  assert.equal(recovery.includes('SECRET'), false)
})

// Value: protects=a map that lists the stop file twice gets its own reason with the file and partial side effects; fails_when=it is reported as outside-package; no_claim=the seal's detection
test('an ambiguous-source refusal names the file the served map lists twice', () => {
  // Arrange
  const error = reactScriptsAmbiguousSourceRefusal('src/App.js')
  // Act
  const recovery = recoveryOf(error)
  // Assert
  assert.deepEqual(error.details, {
    reason: 'ambiguous-source',
    file: 'src/App.js',
    sideEffects: 'partial',
  })
  assert.match(recovery, /details\.file/)
  assert.match(recovery, /#REACT_SCRIPTS_SEAL_FAILED\.$/)
})

// Value: protects=the ambiguous-source message and recovery cover a file named by two served scripts' maps; fails_when=they describe only one map; no_claim=the seal's detection
test('an ambiguous-source refusal covers a file named by two served maps', () => {
  // Arrange
  const error = reactScriptsAmbiguousSourceRefusal('src/App.js')
  // Act
  const recovery = recoveryOf(error)
  // Assert
  assert.match(
    error.message,
    /one map lists it twice, or two served scripts' maps both name it/,
  )
  assert.match(recovery, /in one map or in two scripts' maps/)
})

// Value: protects=an unreadable installed version gets its own sentence and no installedVersion field; fails_when=the message reads "react-scripts undefined is installed"; no_claim=how the manifest is read
test('a react-scripts version refusal without a readable version says so and omits the field', () => {
  // Arrange
  const error = reactScriptsVersionRefusal(undefined)
  // Act
  const message = error.message
  // Assert
  assert.match(message, /no readable version/)
  assert.equal(message.includes('undefined'), false)
  assert.equal('installedVersion' in (error.details ?? {}), false)
  assert.equal(error.details?.requiredMajor, 5)
})

// Value: protects=the exited refusal names no journal path (the run gives the adapter none) and points the agent at the run journal in words; fails_when=a journalPath field or an undefined value comes back; no_claim=the journal's content
test('an exited refusal names the run journal without a journalPath field', () => {
  // Arrange
  const exited = reactScriptsExitedRefusal({ exitCode: 1, signal: null })
  // Act
  const detailKeys = Object.keys(exited.details ?? {})
  // Assert
  assert.equal(detailKeys.includes('journalPath'), false)
  assert.match(recoveryOf(exited), /the run journal/)
})

// Value: protects=the general busy-port recovery in ERROR_RECOVERY names the start script PORT= assignment, like the builder; fails_when=it sends the learner to set a port in the app; no_claim=the builder text
test('the general busy-port recovery names the start script PORT= assignment', () => {
  // Arrange
  const recovery = ERROR_RECOVERY.REACT_SCRIPTS_PORT_UNAVAILABLE
  // Act / Assert
  assert.match(recovery, /PORT= assignment in the start script of the app/)
  assert.equal(recovery.includes('set another port in the app;'), false)
})

// Value: protects=the chat reads the library-needs-package-root fix and its help anchor, not the node-script recovery; fails_when=the refusal falls back to the shared LIBRARY_BUILD_UNSUPPORTED recovery; no_claim=that the chat follows it
test('a react-scripts library refusal for a root app tells the chat to declare packageRoot or drop library', () => {
  // Arrange
  const error = reactScriptsLibraryNeedsPackageRootRefusal()
  // Act
  const described = error.describe()
  // Assert
  assert.ok(
    described.recovery.includes(
      "Declare the Example's folder as configuration.packageRoot beside library, or drop library",
    ),
  )
  assert.ok(
    described.recovery.includes(
      'See codebook://help/repository-browser#library-needs-package-root.',
    ),
  )
  assert.ok(!described.recovery.includes('node-script'))
})

// Value: protects=the version refusal names the supported majors and why an older one is refused, while keeping requiredMajor; fails_when=the reason or supportedMajors is lost; no_claim=the help wording
test('the react-scripts version refusal names the supported majors and why react-scripts 2 is none', () => {
  // Arrange
  const error = reactScriptsVersionRefusal('2.1.8')
  // Act
  const { message } = error
  // Assert
  assert.match(message, /react-scripts 2\.1\.8 is installed/)
  assert.match(message, /supports react-scripts 3 to 5/)
  assert.match(message, /current Node/)
  assert.deepEqual(error.details?.supportedMajors, [3, 4, 5])
  assert.equal(error.details?.requiredMajor, 5)
})
