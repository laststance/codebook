import { isSplitTestFile } from './isSplitTestFile.mjs'
import { planTestShards } from './planTestShards.mjs'

/**
 * Plans one shard's share of the files that {@link planTestShards} splits into name-selected parts, as whole-file calls without any name pattern, so Node's default exit applies and an error raised after a file's last test is reported; called by `scripts/test-shard.mjs --whole-split-files`, once in each job of the `split-files` matrix.
 *
 * {@link planTestShards} balances the split files over `shards` times `lanes` at their recorded totals, so each split file runs whole in exactly one shard, and every shard computes the same division from the same inputs.
 * @param input.files - Base names of the compiled test files.
 * @param input.timings - Parsed timings file.
 * @param input.shard - The shard to plan, from 1 to `shards`.
 * @param input.shards - Number of jobs that share the split files.
 * @param input.lanes - Number of sequences one job runs at the same time.
 * @returns One list of invocations per lane (`{ files, ms }`), covering only this shard's split files:
 * - a lane that no split file falls to is an empty list;
 * - every lane is empty when no file is split.
 * @example
 * planWholeSplitFiles({ files: ['a.test.js'], timings: { files: {} }, shard: 1, shards: 1, lanes: 2 }) // => [[], []]
 * planWholeSplitFiles({
 *   files: ['a.test.js', 'b.test.js'],
 *   timings: { files: { 'a.test.js': { totalMs: 9000, tests: { x: 5000, y: 4000 } }, 'b.test.js': { totalMs: 9000, tests: { x: 5000, y: 4000 } } } },
 *   shard: 2,
 *   shards: 2,
 *   lanes: 1,
 * }) // => [[{ files: ['b.test.js'], ms: 9400 }]]
 */
export function planWholeSplitFiles({ files, timings, shard, shards, lanes }) {
  const splitFiles = files.filter((file) =>
    isSplitTestFile(timings.files[file]),
  )
  const wholeFileTimings = {
    files: Object.fromEntries(
      splitFiles.map((file) => [
        file,
        { totalMs: timings.files[file].totalMs },
      ]),
    ),
  }
  return planTestShards({
    files: splitFiles,
    timings: wholeFileTimings,
    shards,
    lanes,
  })[shard - 1]
}
