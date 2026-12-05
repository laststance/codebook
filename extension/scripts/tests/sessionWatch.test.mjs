import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

import {
  describe,
  parseProcesses,
  projectOf,
  sessionRoots,
  treeLoad,
  usableStatus,
  verdict,
} from '../../../tools/session-watch/session-watch.mjs'

// Value: protects=the owner's rule that Codebook alone gets two QA VMs; fails_when=a lone Codebook session reads as shared; no_claim=how processes are read
test('a lone Codebook session with headroom gives two QA VMs and four build-running workers', () => {
  // Arrange
  const sessions = [{ project: 'codebook', cpu: 20, rssMb: 900, heavy: [] }]

  // Act
  const result = verdict(sessions, { load1: 6, cores: 16, freePercent: 60 })

  // Assert
  assert.deepEqual(
    { mode: result.mode, vms: result.vms, buildCap: result.buildCap },
    { mode: 'codebook-alone', vms: 2, buildCap: 4 },
  )
})

// Value: protects=one VM while another project works; fails_when=a busy other session still gets two VMs or a high cap; no_claim=the wording of the notice
test('another project running a heavy build gives one QA VM and one build-running worker', () => {
  // Arrange
  const sessions = [
    { project: 'codebook', cpu: 20, rssMb: 900, heavy: [] },
    { project: '~/repository/app', cpu: 300, rssMb: 4000, heavy: ['tsc'] },
  ]

  // Act
  const result = verdict(sessions, { load1: 12, cores: 16, freePercent: 50 })

  // Assert
  assert.deepEqual(
    { mode: result.mode, vms: result.vms, buildCap: result.buildCap },
    { mode: 'shared', vms: 1, buildCap: 1 },
  )
})

// Value: protects=the notice firing only on a real change; fails_when=two equal states produce different signatures; no_claim=state file handling
test('the same sessions and headroom give the same verdict signature', () => {
  // Arrange
  const sessions = [{ project: 'codebook', cpu: 5, rssMb: 800, heavy: [] }]
  const host = { load1: 4, cores: 16, freePercent: 70 }

  // Act
  const first = verdict(sessions, host).signature
  const second = verdict(sessions, host).signature

  // Assert
  assert.equal(first, second)
})

// Value: protects=a session's own `claude -p` subprocesses not read as other sessions; fails_when=a scripted claude under a session counts as a session; no_claim=lsof
test('a claude subprocess without a terminal under a session is that session’s work, not another session', () => {
  // Arrange
  const processes = [
    { pid: 100, ppid: 1, cpu: 10, rssMb: 800, tty: 'ttys001', name: 'claude' },
    { pid: 200, ppid: 100, cpu: 1, rssMb: 30, tty: '??', name: 'zsh' },
    { pid: 300, ppid: 200, cpu: 1, rssMb: 20, tty: '??', name: 'python3' },
    { pid: 400, ppid: 300, cpu: 2, rssMb: 320, tty: '??', name: 'claude' },
    { pid: 500, ppid: 1, cpu: 50, rssMb: 900, tty: 'ttys002', name: 'claude' },
  ]

  // Act
  const roots = sessionRoots(processes).map((entry) => entry.pid)
  const firstTree = treeLoad(100, processes)

  // Assert
  assert.deepEqual(roots, [100, 500])
  assert.equal(firstTree.rssMb, 1170)
})

// Value: protects=the watcher reaching the driving agent; fails_when=.claude/settings.json drops the watcher hook or the compaction restore; no_claim=Claude Code's own hook delivery
test('the repository hooks run the session watch and keep the compaction restore', () => {
  // Arrange
  const settings = JSON.parse(
    readFileSync(
      new URL('../../../.claude/settings.json', import.meta.url),
      'utf8',
    ),
  )
  const commandsOf = (event) =>
    settings.hooks[event].flatMap((entry) =>
      entry.hooks.map((hook) => hook.command),
    )

  // Act
  const sessionStart = commandsOf('SessionStart')
  const prompt = commandsOf('UserPromptSubmit')
  const postTool = commandsOf('PostToolUse')

  // Assert
  assert.deepEqual(sessionStart, [
    'node "$CLAUDE_PROJECT_DIR/.codex/restore-product-context.mjs"',
    'node "$CLAUDE_PROJECT_DIR/tools/session-watch/session-watch.mjs" --hook',
  ])
  assert.deepEqual(prompt, [
    'node "$CLAUDE_PROJECT_DIR/tools/session-watch/session-watch.mjs" --hook',
  ])
  assert.deepEqual(postTool, [
    'node "$CLAUDE_PROJECT_DIR/tools/session-watch/session-watch.mjs" --hook',
  ])
})

// Value: protects=a failed process read never reported as Codebook alone; fails_when=a ps failure or empty output yields sessions and two VMs; no_claim=the real ps timeout
test('an unreadable process list gives the cautious verdict of one QA VM and one build-running worker', () => {
  // Arrange
  const host = { load1: 4, cores: 16, freePercent: 70, swapUsedMb: 0, qaVms: 0 }

  // Act
  const failedRead = parseProcesses(null)
  const emptyRead = parseProcesses('')
  const result = verdict(failedRead, host)
  const notice = describe({
    at: '2026-12-05T10:00:00.000Z',
    sessions: failedRead,
    host,
    verdict: result,
  })

  // Assert
  assert.equal(failedRead, null)
  assert.equal(emptyRead, null)
  assert.deepEqual(result, {
    mode: 'unknown',
    vms: 1,
    buildCap: 1,
    signature: 'unknown|vms=1|cap=1',
  })
  assert.match(notice, /unknown\. The process list could not be read/)
  assert.match(notice, /1 QA VM, at most 1 build-running worker/)
})

// Value: protects=a watcher run from a worktree still counting the main checkout as Codebook; fails_when=the parent checkout reads as another project; no_claim=git's own common-dir answer
test('a session in the checkout that owns the watcher worktree counts as Codebook, and another repository does not', () => {
  // Arrange
  const commonDirOf = (folder) =>
    folder.startsWith('/elsewhere/other')
      ? '/elsewhere/other/.git'
      : '/elsewhere/main/.git'

  // Act
  const parentCheckout = projectOf('/elsewhere/main/extension', commonDirOf)
  const otherRepository = projectOf('/elsewhere/other', commonDirOf)

  // Assert
  assert.equal(parentCheckout, 'codebook')
  assert.equal(otherRepository, '/elsewhere/other')
})

// Value: protects=a failed git read never reported as Codebook alone; fails_when=two folders outside Git (both reads answer '') count as the watcher's own checkout; no_claim=the git command itself
test('a folder outside Git is another project when the watcher cannot read its own Git directory', () => {
  // Arrange
  const commonDirOf = () => ''

  // Act
  const project = projectOf('/elsewhere/not-a-repository', commonDirOf)

  // Assert
  assert.equal(project, '/elsewhere/not-a-repository')
})

// Value: protects=every hook call after an upgrade of the watcher; fails_when=a fresh status.json written by the earlier watcher (verdict.key, no signature) is reused, so the hook writes undefined to its seen file and throws until the next sample; no_claim=the file read itself
test('a fresh status written by the earlier watcher is sampled again, not reused by the hook', () => {
  // Arrange
  const now = Date.parse('2026-12-05T08:41:00.000Z')
  const earlierFormat = {
    at: '2026-12-05T08:40:00.000Z',
    verdict: { mode: 'shared', vms: 1, buildCap: 1, key: 'shared|vms=1|cap=1' },
  }
  const currentFormat = {
    at: '2026-12-05T08:40:00.000Z',
    verdict: {
      mode: 'shared',
      vms: 1,
      buildCap: 1,
      signature: 'shared|vms=1|cap=1',
    },
  }
  const staleCurrentFormat = {
    ...currentFormat,
    at: '2026-12-05T08:20:00.000Z',
  }

  // Act
  const reusesEarlier = usableStatus(earlierFormat, now)
  const reusesCurrent = usableStatus(currentFormat, now)
  const reusesStale = usableStatus(staleCurrentFormat, now)

  // Assert
  assert.equal(reusesEarlier, false)
  assert.equal(reusesCurrent, true)
  assert.equal(reusesStale, false)
})
