import assert from 'node:assert/strict'
import fs from 'node:fs'
import { test } from 'node:test'

import { BashBreakpoints } from '../bashBreakpoints'
import type { BashStopReport } from '../pausedBashShell'

import { folderWith } from './utils/bashUnderDebugger'

// Every line number of a breakpoint is reported from every file. 16 frames of a 1 MB script cost 32 whole reads per report, which held the editor in every loop.
test('a report reads each file at most once, and none when no breakpoint can be meant', async (context) => {
  // Arrange
  const { folder, at, dispose } = await folderWith({
    'run.sh': 'deep() { deep; }\ndeep\n',
    'other.sh': 'true\ntrue\ntrue\n',
  })
  context.after(() => dispose())
  const breakpoints = new BashBreakpoints({
    script: at('run.sh'),
    scriptName: 'run.sh',
    citedFiles: [],
  })
  breakpoints.set(at('other.sh'), [{ line: 1 }, { line: 3 }])
  const report = (line: number): BashStopReport => ({
    fileReports: [],
    subshell: '0',
    isScriptShell: true,
    status: '0',
    line,
    command: line === 1 ? 'deep' : 'echo',
    pipeStatus: ['0'],
    argCount: 0,
    args: [],
    frames: Array.from({ length: 16 }, (_, index) => ({
      name: index === 15 ? 'main' : 'deep',
      source: 'run.sh',
      line: index === 15 ? 2 : 1,
    })),
    folder,
    step: 0,
    isStartedMeanwhile: false,
    scriptName: 'run.sh',
    trapHandlers: [],
    exitHandler: undefined,
    hasTraps: false,
    isRepeated: false,
    major: 5,
    mayRunHandlers: false,
    hasEvaluated: false,
  })
  const reads = context.mock.method(fs, 'readFileSync')
  const readsOf = (line: number): number => {
    reads.mock.resetCalls()
    breakpoints.judge(report(line))
    return reads.mock.callCount()
  }

  // Act
  const forAnotherFile = [readsOf(1), readsOf(3)]
  breakpoints.set(at('run.sh'), [{ line: 1 }])
  const forItsOwn = [readsOf(1), readsOf(1)]

  // Assert
  assert.deepEqual(forAnotherFile, [0, 0])
  assert.deepEqual(forItsOwn, [1, 1])
})

// Bash 3.2 has no number that tells the shell of a `<( … )` from the script's own. Taken for the script's, its pause would read as the script's place, and Step Over would wait in the wrong shell.
test('the shell of a process substitution is told from the script’s own by where its command stands', async (context) => {
  // Arrange
  const { folder, at, dispose } = await folderWith({
    'run.sh': [
      'part() {',
      '  echo hi',
      '}',
      'read -r text < <(part)',
      'part',
      'part; cat <(part)',
    ].join('\n'),
  })
  context.after(() => dispose())
  const breakpoints = new BashBreakpoints({
    script: at('run.sh'),
    scriptName: 'run.sh',
    citedFiles: [],
  })
  const calledFrom = (line: number): BashStopReport => ({
    fileReports: [],
    subshell: '0',
    isScriptShell: undefined,
    status: '0',
    line: 2,
    command: 'echo hi',
    pipeStatus: ['0'],
    argCount: 0,
    args: [],
    frames: [
      { name: 'part', source: 'run.sh', line: 2 },
      { name: 'main', source: 'run.sh', line },
    ],
    folder,
    step: 0,
    isStartedMeanwhile: undefined,
    scriptName: 'run.sh',
    trapHandlers: [],
    exitHandler: undefined,
    hasTraps: false,
    isRepeated: false,
    major: 3,
    mayRunHandlers: false,
    hasEvaluated: false,
  })
  const reports = [calledFrom(4), calledFrom(5), calledFrom(6)]

  // Act
  for (const report of reports) breakpoints.settleShell(report)

  // Assert
  assert.deepEqual(
    reports.map((report) => [report.isScriptShell, report.isStartedMeanwhile]),
    [
      [false, true],
      [true, false],
      // The line calls it on both sides of the brackets.
      [undefined, undefined],
    ],
  )
})
