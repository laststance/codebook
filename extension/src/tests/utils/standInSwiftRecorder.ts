import { chmod, link, mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

import type { SwiftCommandRecorder } from '../../utils/compileSwiftCommandRecorder'

/**
 * Lays out a stand-in for Codebook's command recorder that keeps its protocol (`SWIFT_COMMAND_RECORDER_SOURCE`): as `swiftc` it records the call, waits for the acceptance and puts itself where the program would go; as that program it records its start and waits; as another tool it records a refusal.
 *
 * Why it exists: the real recorder is a C program for macOS, and what Codebook does with its records is the same on every system.
 * Called by the tests of `recordSwiftCommand` that run on Linux too.
 *
 * @param folder - The run's private folder, canonical.
 * @param workspace - The repository, into which nothing is built.
 * @returns The recorder as `compileSwiftCommandRecorder` gives it.
 * @example const recorder = await standInSwiftRecorder(folder, repository.root)
 */
export async function standInSwiftRecorder(
  folder: string,
  workspace: string,
): Promise<SwiftCommandRecorder> {
  const toolsFolder = join(folder, 'tools')
  const recorder: SwiftCommandRecorder = {
    toolsFolder,
    recorder: join(toolsFolder, 'swiftc'),
    recordFile: join(folder, 'record'),
    acceptedFile: join(folder, 'accepted'),
  }
  await mkdir(toolsFolder)
  await writeFile(recorder.recordFile, '')
  await writeFile(
    recorder.recorder,
    `#!${process.execPath}
const fs = require('node:fs')
const path = require('node:path')
const self = fs.realpathSync(process.argv[1])
const values = process.argv.slice(2)
const save = (role, recorded) =>
  fs.appendFileSync(
    ${JSON.stringify(recorder.recordFile)},
    ['record', process.cwd(), String(recorded.length + 1), role, ...recorded, ...Object.entries(process.env).map((entry) => entry.join('=')), 'end', ''].join('\\0'),
  )
const hold = () => setInterval(() => {}, 1000)
const place = () => {
  const output = values[values.indexOf('-o') + 1]
  const target = path.resolve(output)
  if (target.startsWith(${JSON.stringify(`${workspace}/`)})) {
    save('refused', ['output-in-repository', output])
    return hold()
  }
  fs.copyFileSync(self, target)
  fs.chmodSync(target, 0o700)
  process.exit(0)
}
if (path.dirname(self) !== ${JSON.stringify(toolsFolder)}) {
  save('program', [self, ...values])
  hold()
} else if (path.basename(self) === 'swiftc') {
  save('swiftc', values)
  setInterval(() => fs.existsSync(${JSON.stringify(recorder.acceptedFile)}) && place(), 10)
} else {
  save('refused', ['unsupported-tool', path.basename(self)])
  hold()
}
`,
  )
  await chmod(recorder.recorder, 0o755)
  for (const tool of ['swift', 'xcodebuild', 'xcrun'])
    await link(recorder.recorder, join(toolsFolder, tool))
  return recorder
}
