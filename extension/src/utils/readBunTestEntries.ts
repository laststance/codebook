import type { FileHandle } from 'node:fs/promises'

import { BUN_TEST_ENTRIES_LIMIT_BYTES } from '../constants'
import { BUN_TEST_CALLBACK_APART_MARKER } from '../runtimeSupport/bunTestHold'

import { openWithoutFollowing } from './openWithoutFollowing'
import { readUpToLimit } from './readUpToLimit'

/** The count as the test bootstrap writes it: a whole number in decimal digits, without a sign or a leading zero. */
const WRITTEN_COUNT = /^(?:0|[1-9]\d*)$/

/**
 * Reads how many tests Bun entered in a `bun test` run, as the test bootstrap's `afterAll` wrote it into the run's private report folder once the tests ended (the run's release names the file: {@link bunTestHoldReleaseExpression}), or the marker the bootstrap writes instead once it registered an `onTestFinished` callback of the test apart ({@link BUN_TEST_CALLBACK_APART_MARKER}).
 * Why it exists: Bun's report shows a test that its `retry` or `repeats` option ran again as one test case with its last attempt's result, so only this count tells the run whether Bun ran the cited test again after a stop paused; and Bun ends a callback registered apart where Bun alone could wait for its `done` and time the test out, so only the marker tells the run that the report's result is unconfirmed. The file comes from the learner's test process, so it is opened as Bun's report is: without following a link, never waiting on a named pipe, and read only as a regular file within {@link BUN_TEST_ENTRIES_LIMIT_BYTES}.
 * Called by {@link OwnedNodeTestRun} once Bun's report confirmed the cited test.
 * @param file - The count's file.
 * @returns
 * - the count, for a file that holds exactly a whole number
 * - {@link BUN_TEST_CALLBACK_APART_MARKER}, for a file that holds exactly that marker
 * - `undefined` when nothing stands at the path, it is a link, a pipe or no regular file, it is larger than the limit or cannot be read, or it holds anything else
 * @example
 * await readBunTestEntries('/tmp/codebook-bun-test-report-x/tests-entered') // => 2 after a test its retry option ran again
 * await readBunTestEntries('/tmp/codebook-bun-test-report-x/tests-entered') // => 'callback-apart' after a test that registered an onTestFinished callback in another timer's work
 * await readBunTestEntries('/tmp/codebook-bun-test-report-x/missing') // => undefined
 */
export async function readBunTestEntries(
  file: string,
): Promise<number | typeof BUN_TEST_CALLBACK_APART_MARKER | undefined> {
  let handle: FileHandle
  try {
    handle = await openWithoutFollowing(file)
  } catch {
    return undefined
  }
  try {
    const status = await handle.stat()
    // A pipe, a folder or a device holds no count, and a read of a pipe would wait for a writer.
    if (!status.isFile() || status.size > BUN_TEST_ENTRIES_LIMIT_BYTES)
      return undefined
    const text = (
      await readUpToLimit(handle, status.size, BUN_TEST_ENTRIES_LIMIT_BYTES)
    )?.toString('latin1')
    // The marker stands for the count exactly as the bootstrap writes it; any other text that is no count reads as none.
    if (text === BUN_TEST_CALLBACK_APART_MARKER) return text
    return text !== undefined && WRITTEN_COUNT.test(text)
      ? Number(text)
      : undefined
  } catch {
    return undefined
  } finally {
    await handle.close().catch(() => undefined)
  }
}
