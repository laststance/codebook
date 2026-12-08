import assert from 'node:assert/strict'
import { join } from 'node:path'
import { test } from 'node:test'

import { needsBaselineTierOff } from '../utils/needsBaselineTierOff'
import { nextLaunchArguments } from '../utils/nextLaunchArguments'
import { readNextDebuggerImport } from '../utils/readNextDebuggerImport'

// Value: protects=only a Node release that skips a stop inside a hot callback gets the baseline switch (Node 24 and later), whichever way its release is written; fails_when=Node 24 or 26 is read as unaffected (the stop is skipped as in Cycle 0167), or Node 22 or an unreadable text gets an option it does not need; no_claim=which releases really skip the stop (observed on 24.21, 24.23 and 26.14; 22.23 pauses: Issue 423)
test('Node 24 and later need the baseline switch, older releases and unreadable texts do not', () => {
  // Arrange
  const releases = ['v24.22.1', '24.22.1', 'v26.14.0', 'v22.23.5', '20.9.0', '']
  // Act
  const answers = releases.map((release) => needsBaselineTierOff(release))
  // Assert
  assert.deepEqual(answers, [true, true, true, false, false, false])
})

// Value: protects=a Next launch names the debugger import with --import before every --require preload, so it never becomes a second --require (next 16.1.4 joins repeated --require options into one path and its forked server then fails to start: Issue 423); fails_when=the import is passed with --require, comes after a preload, or appears in a launch that has none; seam=the pure argument builder; no_claim=that Next hands --import to its forked server (observed natively) and that the import pauses the stop (baselineTierBreakpoint.test.ts)
test('a Next launch imports the debugger module first, before the identity and the library preload', () => {
  // Arrange
  const nextExecutable = '/app/node_modules/next/dist/bin/next'
  // Act
  const withEveryOption = nextLaunchArguments(nextExecutable, 3000, {
    debuggerImport: 'data:text/javascript,probe',
    identity: { preloadPath: '/tmp/run/identity.cjs', secret: 'aa' },
    preloadPath: '/tmp/run/preload.cjs',
  })
  const withTheImportOnly = nextLaunchArguments(nextExecutable, 3000, {
    debuggerImport: 'data:text/javascript,probe',
  })
  const withoutTheImport = nextLaunchArguments(nextExecutable, 3000, {
    debuggerImport: undefined,
  })
  // Assert
  assert.deepEqual(withEveryOption, [
    '--import',
    'data:text/javascript,probe',
    '--require',
    '/tmp/run/identity.cjs',
    '--require',
    '/tmp/run/preload.cjs',
    '/app/node_modules/next/dist/bin/next',
    'dev',
    '--webpack',
    '--hostname',
    '127.0.0.1',
    '--port',
    '3000',
  ])
  assert.deepEqual(withTheImportOnly, [
    '--import',
    'data:text/javascript,probe',
    '/app/node_modules/next/dist/bin/next',
    'dev',
    '--webpack',
    '--hostname',
    '127.0.0.1',
    '--port',
    '3000',
  ])
  assert.deepEqual(withoutTheImport, [
    '/app/node_modules/next/dist/bin/next',
    'dev',
    '--webpack',
    '--hostname',
    '127.0.0.1',
    '--port',
    '3000',
  ])
})

// Value: protects=a Next run whose server is debugged on the suite's Node (24) gets the import that turns the baseline compiler off, a run with browser stops only gets none, and a Node whose release cannot be read leaves the launch as it was; fails_when=a debugged server starts without the import (the stop inside a callback is skipped), a server nobody debugs loses its baseline tier, or an unreadable Node fails the start; no_claim=the adapter's own call (the run harness starts no real Next); the suite's real Node answers the release here
test('the debugger import is given for a debugged server on the suite’s Node and for nothing else', async () => {
  // Arrange
  const signal = new AbortController().signal
  const missingNode = join(__dirname, 'no-such-node-executable')
  // Act
  const debugged = await readNextDebuggerImport({
    inspectServer: true,
    node: process.execPath,
    signal,
  })
  const notDebugged = await readNextDebuggerImport({
    inspectServer: false,
    node: process.execPath,
    signal,
  })
  const unreadable = await readNextDebuggerImport({
    inspectServer: true,
    node: missingNode,
    signal,
  })
  // Assert
  assert.equal(
    debugged,
    'data:text/javascript,import%7BsetFlagsFromString%7Dfrom%22node%3Av8%22%3BsetFlagsFromString(%22--no-sparkplug%22)',
  )
  assert.equal(notDebugged, undefined)
  assert.equal(unreadable, undefined)
})
