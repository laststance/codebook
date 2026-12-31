/**
 * Opens the replay of the newest drive as a chat does, with one call, and tells what the replay waits for.
 *
 *   node open-replay.mjs [Code|Cursor|Devin]      in the folder of the application, in the QA machine, after a drive kept a replay
 *
 * Why: a replay that a chat opens while the learner types elsewhere asks for a press first. Put the keyboard into the chat's box
 * (tools/qa-vm/vm.sh click:…) before it runs, then look at the panes and press Open Replay in one of them.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

import { connect } from './client.mjs'

const { tool, read, instanceId } = await connect(process.argv[2] ?? 'Code')
const folder = join(homedir(), 'qa/drive')
const [newest] = readdirSync(folder)
  .filter((name) => name.endsWith('.json'))
  .map((name) => join(folder, name))
  .sort((left, right) => statSync(right).mtimeMs - statSync(left).mtimeMs)
const { final } = JSON.parse(readFileSync(newest, 'utf8'))
if (!final?.openReplayArguments) {
  console.log('the newest drive kept no replay:', newest)
  process.exit(1)
}
const opening = tool('codebook_playback', final.openReplayArguments).then(
  (answer) => console.log('ANSWER', JSON.stringify(answer).slice(0, 600)),
  (error) => {
    console.log('REFUSED', error.message.slice(0, 600))
    process.exitCode = 1
  },
)
let told
for (let look = 0; look < 40; look += 1) {
  const state = await read(`codebook://${instanceId}/playback`)
  const says = JSON.stringify([state.readiness, state.waitsForPress])
  if (says !== told) console.log(`${look}s`, says)
  told = says
  if (state.readiness === 'ready' && !state.waitsForPress) break
  await delay(1_000)
}
await opening
process.exit()
