import type { FileHandle } from 'node:fs/promises'

import { BUN_TEST_ENTRIES_LIMIT_BYTES } from '../constants'

import { openWithoutFollowing } from './openWithoutFollowing'
import { readUpToLimit } from './readUpToLimit'

/** The count as the test bootstrap writes it: a whole number in decimal digits, without a sign or a leading zero. */
const WRITTEN_COUNT = /^(?:0|[1-9]\d*)$/

/**
 * Reads how many tests Bun entered in a `bun test` run, as the test bootstrap's `afterAll` wrote it into the run's private report folder once the tests ended (the run's release names the file: {@link bunTestHoldReleaseExpression}).
 * Why it exists: Bun's report shows a test that its `retry` or `repeats` option ran again as one test case with its last attempt's result, so only this count tells the run whether Bun ran the cited test again after a stop paused. The file comes from the learner's test process, so it is opened as Bun's report is: without following a link, never waiting on a named pipe, and read only as a regular file within {@link BUN_TEST_ENTRIES_LIMIT_BYTES}.
 * Called by {@link OwnedNodeTestRun} once Bun's report confirmed the cited test.
 * @param file - The count's file.
 * @returns
 * - the count, for a file that holds exactly a whole number
 * - `undefined` when nothing stands at the path, it is a link, a pipe or no regular file, it is larger than the limit or cannot be read, or it holds anything else
 * @example
 * await readBunTestEntries('/tmp/codebook-bun-test-report-x/tests-entered') // => 2 after a test its retry option ran again
 * await readBunTestEntries('/tmp/codebook-bun-test-report-x/missing') // => undefined
 */
export async function readBunTestEntries(
  file: string,
): Promise<number | undefined> {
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
    return text !== undefined && WRITTEN_COUNT.test(text)
      ? Number(text)
      : undefined
  } catch {
    return undefined
  } finally {
    await handle.close().catch(() => undefined)
  }
}
