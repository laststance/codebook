import assert from 'node:assert/strict'
import { test } from 'node:test'

import type {
  CdpSessionId,
  DebugSessionId,
  InstanceId,
  OneBasedColumn,
  OneBasedLine,
  RunId,
  RuntimeId,
  StopIndex,
  StopNumber,
  StudyId,
  WorkspaceKey,
  ZeroBasedLine,
} from '../domainTypes'
import type { RecordingBinding } from '../recordingSchemas'
import type { StudyService } from '../service'

/** The ids of one run, each as the code that makes it gives it. */
const RUN_ID: RunId = '1e75d823-f253-46ae-ac79-d51382202c6b'
const RUNTIME_ID: RuntimeId = '4a323bee-6c0f-4f0e-9d55-0f1c7a2b8e31'
const INSTANCE_ID: InstanceId = '9cd980a6-1a72-4ffd-a6d4-6790ac57d488'

// This file is a check of the compiler first: an `@ts-expect-error` whose line compiles is an error of `pnpm typecheck`.

// Value: protects=an id of one concept cannot be passed as another; fails_when=the mark is lost and TypeScript accepts a RunId as a StudyId (an unused @ts-expect-error is an error); no_claim=a plain string that holds the wrong id
test('an id of one concept is refused where another one belongs', () => {
  // Arrange
  const protocolSession: CdpSessionId = '1B2C3D4E5F60718293A4B5C6D7E8F901'
  const workspaceKey: WorkspaceKey = 'a'.repeat(64)
  const records: Pick<StudyService['records'], 'get'> = new Map()

  // Act
  // @ts-expect-error a run's id names no saved study
  const study: StudyId = RUN_ID
  // @ts-expect-error the id of the object that drives a run is not the service's id of the run
  const run: RunId = RUNTIME_ID
  // @ts-expect-error a target session of the browser protocol is no debug session of the editor
  const debugSession: DebugSessionId = protocolSession
  // @ts-expect-error the service keeps its runs by its own id, so this look finds nothing
  const record = records.get(RUNTIME_ID)
  const exchanged: RecordingBinding = {
    workspaceKey,
    instanceId: INSTANCE_ID,
    // @ts-expect-error the two ids of a run are exchanged
    runId: RUNTIME_ID,
    runtimeId: RUN_ID,
  }

  // Assert: the values themselves are plain strings, so only the compiler can tell them apart
  assert.equal(study, RUN_ID)
  assert.equal(run, RUNTIME_ID)
  assert.equal(debugSession, protocolSession)
  assert.equal(record, undefined)
  assert.equal(exchanged.runId, RUNTIME_ID)
})

// Value: protects=a stop, a line and a column that count from 0 cannot be passed where one is counted from 1, nor a column as a line; fails_when=the mark is lost and TypeScript accepts them (an unused @ts-expect-error is an error); no_claim=whether a value's own type says the right base
test('a number that is counted another way is refused', () => {
  // Arrange
  const stopNumber: StopNumber = 1
  const shownLine: OneBasedLine = 138
  const shownColumn: OneBasedColumn = 9

  // Act
  // @ts-expect-error a stop's number is counted from 1, its place in the list from 0
  const stopIndex: StopIndex = stopNumber
  // @ts-expect-error the line an editor shows is one above its place in an array of lines
  const placeInLines: ZeroBasedLine = shownLine
  // @ts-expect-error a column is no line
  const line: OneBasedLine = shownColumn

  // Assert: the values themselves are plain numbers, so only the compiler can tell them apart
  assert.equal(stopIndex, 1)
  assert.equal(placeInLines, 138)
  assert.equal(line, 9)
})

// Value: protects=everyone who makes an id: a value of the editor, a saved file, a template or a sum needs no cast; fails_when=the mark becomes a hard brand and every maker of a value must cast; no_claim=that the plain value is the right one
test('a plain string is accepted as an id, and the result of a sum as a line', () => {
  // Arrange
  const shownLine: OneBasedLine = 138

  // Act
  const study: StudyId = `${INSTANCE_ID}_${RUN_ID}`
  const run: RunId = JSON.parse('"1e75d823-f253-46ae-ac79-d51382202c6b"')
  const text: string = study
  const placeInLines: ZeroBasedLine = shownLine - 1

  // Assert
  assert.equal(
    text,
    '9cd980a6-1a72-4ffd-a6d4-6790ac57d488_1e75d823-f253-46ae-ac79-d51382202c6b',
  )
  assert.equal(run, RUN_ID)
  assert.equal(placeInLines, 137)
})
