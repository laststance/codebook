import assert from 'node:assert/strict'
import { test } from 'node:test'

import { sessionRoots, treeLoad, verdict } from './session-watch.mjs'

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

// Value: protects=the notice firing only on a real change; fails_when=two equal states produce different keys; no_claim=state file handling
test('the same sessions and headroom give the same verdict key', () => {
  // Arrange
  const sessions = [{ project: 'codebook', cpu: 5, rssMb: 800, heavy: [] }]
  const host = { load1: 4, cores: 16, freePercent: 70 }

  // Act
  const first = verdict(sessions, host).key
  const second = verdict(sessions, host).key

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
