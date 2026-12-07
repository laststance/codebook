import assert from 'node:assert/strict'
import test from 'node:test'

import { operationWindowOf } from '../utils/operationWindowOf'

// Value: protects=a page request is placed in the window of the last operation whose input was sent at or before the request, 0 before the first one, so a route-handler stop and a pause's pageRequests fact name the same operation for the same request; fails_when=a request exactly at an input lands in the earlier window, a request before the first input is given window 1, or a request after the last input is not given the last window; no_claim=the wall times the run notes (the test passes them in)
test('a request belongs to the window of the last operation sent at or before it', () => {
  // Arrange
  const dispatchedAtMs = [1_002_000, 1_010_000]
  const receiptWindow = 2
  // Act
  const windows = [
    operationWindowOf(dispatchedAtMs, receiptWindow, 1_001_999),
    operationWindowOf(dispatchedAtMs, receiptWindow, 1_002_000),
    operationWindowOf(dispatchedAtMs, receiptWindow, 1_009_999),
    operationWindowOf(dispatchedAtMs, receiptWindow, 1_010_000),
    operationWindowOf(dispatchedAtMs, receiptWindow, 1_500_000),
  ]
  // Assert
  assert.deepEqual(windows, [0, 1, 1, 2, 2])
})

// Value: protects=a request is never placed in an operation that had not been dispatched when its event arrived, and a request with no wall time or an operation with no noted send time falls back to receipt order; fails_when=the window passes the receipt window, or a request without a wall time is given window 0; no_claim=none beyond protects
test('the window never passes the operations dispatched at receipt, and unknown times count by receipt order', () => {
  // Arrange
  const sparseDispatchedAtMs: (number | undefined)[] = []
  sparseDispatchedAtMs[1] = 1_010_000
  // Act
  const capped = operationWindowOf([1_002_000, 1_010_000], 1, 1_500_000)
  const withoutWallTime = operationWindowOf(
    [1_002_000, 1_010_000],
    2,
    undefined,
  )
  const withUnnotedOperation = operationWindowOf(
    sparseDispatchedAtMs,
    2,
    1_005_000,
  )
  // Assert
  assert.deepEqual([capped, withoutWallTime, withUnnotedOperation], [1, 2, 1])
})
