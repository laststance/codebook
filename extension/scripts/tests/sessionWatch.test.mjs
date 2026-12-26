import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import {
  describe,
  parseProcesses,
  projectOf,
  sessionRoots,
  treeLoad,
  usableStatus,
  verdict,
} from '../../../tools/session-watch/session-watch.mjs'

/**
 * Writes an executable shell script into a folder that a test puts alone on the watcher's PATH, as a stand-in for a system command.
 * @param {string} folder - The folder.
 * @param {string} name - The command's name.
 * @param {string[]} lines - The script's lines after its shebang.
 * @example writeFakeCommand(binFolder, 'ps', ['exit 1'])
 */
const writeFakeCommand = (folder, name, lines) => {
  const path = join(folder, name)
  writeFileSync(path, ['#!/bin/sh', ...lines, ''].join('\n'))
  chmodSync(path, 0o755)
}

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

// Value: protects=the notice firing only on a real change; fails_when=two equal states produce different signatures, or no signature at all (two undefined values are equal too); no_claim=state file handling
test('the same sessions and headroom give the same verdict signature', () => {
  // Arrange
  const sessions = [{ project: 'codebook', cpu: 5, rssMb: 800, heavy: [] }]
  const host = { load1: 4, cores: 16, freePercent: 70 }

  // Act
  const first = verdict(sessions, host).signature
  const second = verdict(sessions, host).signature

  // Assert
  assert.equal(first, 'codebook-alone|vms=2|cap=4|others=')
  assert.equal(second, first)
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
    'node "$CLAUDE_PROJECT_DIR/.claude/restore-product-context.mjs"',
    'node "$CLAUDE_PROJECT_DIR/tools/session-watch/session-watch.mjs" --hook',
  ])
  assert.deepEqual(prompt, [
    'node "$CLAUDE_PROJECT_DIR/tools/session-watch/session-watch.mjs" --hook',
  ])
  assert.deepEqual(postTool, [
    'node "$CLAUDE_PROJECT_DIR/tools/session-watch/session-watch.mjs" --hook',
  ])
})

// Value: protects=a Mac saturated by work no session's process tree holds (on 2026-12-05 the background shells and 84 headless Chrome processes of another project, load 50 on 16 cores, while its session read 297% CPU) from more Codebook builds; fails_when=the cap reads the sessions alone, so four or two build-running workers are allowed on a saturated host; no_claim=who caused the load
test('a host whose load is twice its cores allows one build-running worker, whatever the sessions show', () => {
  // Arrange
  const codebook = { project: 'codebook', cpu: 20, rssMb: 900, heavy: [] }
  const idleOther = { project: '~/other', cpu: 5, rssMb: 600, heavy: [] }
  const saturated = { load1: 50, cores: 16, freePercent: 60 }

  // Act
  const alone = verdict([codebook], saturated)
  const shared = verdict([codebook, idleOther], saturated)

  // Assert
  assert.deepEqual(
    { alone: alone.buildCap, shared: shared.buildCap },
    { alone: 1, shared: 1 },
  )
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

// Value: protects=every hook call and --print after an upgrade of the watcher or a status cut short; fails_when=a fresh status written by the earlier watcher (verdict.key, no signature), one without the sessions and host the formatter reads, or one whose session entry lacks a field the formatter reads (heavy) is reused, so the hook writes undefined to its seen file or --print throws until the next sample; no_claim=the file read itself
test('a fresh status written by the earlier watcher, or cut short, is sampled again, not reused by the hook', () => {
  // Arrange
  const now = Date.parse('2026-12-05T08:41:00.000Z')
  const host = {
    load1: 4,
    cores: 16,
    freePercent: 70,
    swapUsedMb: 0,
    qaVms: 0,
  }
  const earlierFormat = {
    at: '2026-12-05T08:40:00.000Z',
    sessions: [],
    host,
    verdict: { mode: 'shared', vms: 1, buildCap: 1, key: 'shared|vms=1|cap=1' },
  }
  const currentFormat = {
    at: '2026-12-05T08:40:00.000Z',
    sessions: [],
    host,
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
  // A complete verdict without the sessions and host the formatter reads.
  const cutShort = {
    at: '2026-12-05T08:40:00.000Z',
    verdict: currentFormat.verdict,
  }
  // A session entry the formatter cannot describe: it has no list of heavy tools.
  const sessionWithoutHeavy = {
    ...currentFormat,
    sessions: [{ project: 'other', cpu: 5, rssMb: 800 }],
  }
  const completeSession = {
    ...currentFormat,
    sessions: [{ project: 'other', cpu: 5, rssMb: 800, heavy: [] }],
  }

  // Act
  const reusesEarlier = usableStatus(earlierFormat, now)
  const reusesCurrent = usableStatus(currentFormat, now)
  const reusesStale = usableStatus(staleCurrentFormat, now)
  const reusesCutShort = usableStatus(cutShort, now)
  const reusesSessionWithoutHeavy = usableStatus(sessionWithoutHeavy, now)
  const reusesCompleteSession = usableStatus(completeSession, now)

  // Assert
  assert.equal(reusesEarlier, false)
  assert.equal(reusesCurrent, true)
  assert.equal(reusesStale, false)
  assert.equal(reusesCutShort, false)
  assert.equal(reusesSessionWithoutHeavy, false)
  assert.equal(reusesCompleteSession, true)
})

// Generated by the /gstack-ship coverage audit (Cycle 0162, pass 1).
// Value: protects=a readable ps listing reaching the verdict as sessions;
// fails_when=parseProcesses returns null, drops a column or keeps a non-process line;
// why_new=only the null and empty reads were asserted, never a parsed listing; seam=none;
// no_claim=the real ps output of this Mac (a fixed listing stands in for it)
test('a readable ps listing parses into one entry per process line with its columns and no entry for a line that is no process', () => {
  // Arrange
  const output = [
    '    1     0   0.4  25600 ??       /sbin/launchd',
    '28880 28871  12.5 921600 ttys001  /Users/me/.local/bin/claude',
    'not a process line',
    '',
  ].join('\n')

  // Act
  const processes = parseProcesses(output)

  // Assert
  assert.deepEqual(processes, [
    { pid: 1, ppid: 0, cpu: 0.4, rssMb: 25, tty: '??', name: 'launchd' },
    {
      pid: 28880,
      ppid: 28871,
      cpu: 12.5,
      rssMb: 900,
      tty: 'ttys001',
      name: 'claude',
    },
  ])
})

// Generated by the /gstack-ship coverage audit (Cycle 0162, pass 1).
// Value: protects=--print never reading a failed ps as an idle machine;
// fails_when=sample() passes [] not null on a ps failure, or the history line throws;
// why_new=units cover verdict(null) and describe(null) but not sample()'s own plumbing; seam=none;
// no_claim=the real ps and launchd (a PATH-only ps that exits 1 stands in)
test('--print with a ps that fails reports the unknown verdict and records the sample without sessions', () => {
  // Arrange: a state folder of its own and a PATH holding only a ps that fails, so no other command resolves either.
  const root = mkdtempSync(join(tmpdir(), 'session-watch-'))
  const binFolder = join(root, 'bin')
  mkdirSync(binFolder)
  const failingPs = join(binFolder, 'ps')
  writeFileSync(failingPs, '#!/bin/sh\nexit 1\n')
  chmodSync(failingPs, 0o755)
  const watcher = new URL(
    '../../../tools/session-watch/session-watch.mjs',
    import.meta.url,
  )
  try {
    // Act
    const printed = execFileSync(
      process.execPath,
      [fileURLToPath(watcher), '--print'],
      {
        encoding: 'utf8',
        env: { PATH: binFolder, XDG_STATE_HOME: join(root, 'state') },
      },
    )
    const stateFolder = join(root, 'state', 'codebook', 'session-watch')
    const status = JSON.parse(
      readFileSync(join(stateFolder, 'status-v2.json'), 'utf8'),
    )
    const history = JSON.parse(
      readFileSync(join(stateFolder, 'history.jsonl'), 'utf8').trim(),
    )

    // Assert
    assert.match(printed, /: unknown\. The process list could not be read/)
    assert.match(printed, /1 QA VM, at most 1 build-running worker/)
    assert.deepEqual(
      {
        sessions: status.sessions,
        verdict: status.verdict,
        historyVerdict: history.verdict,
        historySessions: history.sessions,
      },
      {
        sessions: null,
        verdict: {
          mode: 'unknown',
          vms: 1,
          buildCap: 1,
          signature: 'unknown|vms=1|cap=1',
        },
        historyVerdict: 'unknown|vms=1|cap=1',
        historySessions: [],
      },
    )
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

// Value: protects=a checkout still on the earlier watcher (its hooks read status.json and its verdict.key) beside this one: this watcher keeps its status in its own file, leaves status.json as it was, and its seen file holds the same verdict string the earlier watcher wrote there; fails_when=this watcher overwrites the shared status.json without the key field, so the earlier watcher's hook writes undefined to its seen file and throws on every call; no_claim=the earlier watcher's own run (its status.json is written by the test as that watcher leaves it)
test('the watcher keeps its status in its own file and leaves the earlier watcher’s status.json as it was', () => {
  // Arrange: a state folder holding a fresh status.json of the earlier watcher, and a PATH holding only a ps that fails.
  const root = mkdtempSync(join(tmpdir(), 'session-watch-'))
  const binFolder = join(root, 'bin')
  mkdirSync(binFolder)
  const failingPs = join(binFolder, 'ps')
  writeFileSync(failingPs, '#!/bin/sh\nexit 1\n')
  chmodSync(failingPs, 0o755)
  const stateFolder = join(root, 'state', 'codebook', 'session-watch')
  mkdirSync(stateFolder, { recursive: true })
  const earlierStatus = JSON.stringify({
    at: new Date().toISOString(),
    sessions: [],
    host: { load1: 1, cores: 16, freePercent: 80, swapUsedMb: 0, qaVms: 0 },
    verdict: { mode: 'shared', vms: 1, buildCap: 1, key: 'shared|vms=1|cap=1' },
  })
  writeFileSync(join(stateFolder, 'status.json'), earlierStatus)
  const watcher = fileURLToPath(
    new URL('../../../tools/session-watch/session-watch.mjs', import.meta.url),
  )
  try {
    // Act: one hook call of this watcher.
    execFileSync(process.execPath, [watcher, '--hook'], {
      encoding: 'utf8',
      input: '{"session_id":"probe","hook_event_name":"PostToolUse"}',
      env: { PATH: binFolder, XDG_STATE_HOME: join(root, 'state') },
    })

    // Assert
    assert.deepEqual(
      {
        earlierStatus: readFileSync(join(stateFolder, 'status.json'), 'utf8'),
        ownSignature: JSON.parse(
          readFileSync(join(stateFolder, 'status-v2.json'), 'utf8'),
        ).verdict.signature,
        seen: readFileSync(join(stateFolder, 'seen-probe.txt'), 'utf8'),
      },
      {
        earlierStatus,
        ownSignature: 'unknown|vms=1|cap=1',
        seen: 'unknown|vms=1|cap=1',
      },
    )
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

// Value: protects=a session of another repository counted as another project while the watcher's own environment names a repository through GIT_DIR (a hook started from a git command's environment); fails_when=git's repository variables pick the repository for both lookups, so two unrelated folders share one common Git directory and another project reads as Codebook (two QA VMs while another project is active); no_claim=git versions below 2.31 (--path-format), and the other repository variables (GIT_WORK_TREE, GIT_COMMON_DIR, GIT_INDEX_FILE) are removed with GIT_DIR but not exercised one by one (GIT_CEILING_DIRECTORIES has its own test below)
test('a folder of another repository is another project while the watcher inherits a GIT_DIR naming some repository', () => {
  // Arrange: two unrelated repositories; the watcher's process names the first through GIT_DIR.
  const root = mkdtempSync(join(tmpdir(), 'session-watch-git-'))
  const named = join(root, 'named')
  const other = join(root, 'other')
  const gitEnv = Object.fromEntries(
    Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_')),
  )
  execFileSync('git', ['init', '-q', named], { env: gitEnv })
  execFileSync('git', ['init', '-q', other], { env: gitEnv })
  const previous = process.env.GIT_DIR
  let labelWithoutGitDir
  let project
  try {
    // The folder's own label without GIT_DIR: its path, or a home-relative ~/… one when the temporary folder lies under the home folder.
    delete process.env.GIT_DIR
    labelWithoutGitDir = projectOf(other)
    process.env.GIT_DIR = join(named, '.git')

    // Act
    project = projectOf(other)
  } finally {
    if (previous === undefined) delete process.env.GIT_DIR
    else process.env.GIT_DIR = previous
    rmSync(root, { recursive: true, force: true })
  }

  // Assert: the same label as without GIT_DIR, which is not Codebook's.
  assert.deepEqual(
    { project, isCodebook: project === 'codebook' },
    { project: labelWithoutGitDir, isCodebook: false },
  )
})

// Value: protects=a Codebook session in a subfolder of a sibling worktree counted as Codebook while the watcher's own environment carries GIT_CEILING_DIRECTORIES naming that worktree's root; fails_when=git's lookup of the subfolder inherits the ceiling, stops below the worktree's root and answers nothing, so the same repository's worktree reads as another project (one QA VM and a lower cap while Codebook is alone); no_claim=git versions below 2.31 (--path-format); a ceiling given as a symbolic link's path (the test passes the folder's real path)
test('a subfolder of a sibling worktree is Codebook while the watcher inherits a GIT_CEILING_DIRECTORIES naming that worktree', () => {
  // Arrange: a repository that holds a copy of the watcher, a worktree of it with a subfolder, and a ceiling at the worktree's root.
  const root = realpathSync(
    mkdtempSync(join(tmpdir(), 'session-watch-ceiling-')),
  )
  const checkout = join(root, 'checkout')
  const worktree = join(root, 'worktree')
  const watcherCopy = join(
    checkout,
    'tools',
    'session-watch',
    'session-watch.mjs',
  )
  const gitEnv = Object.fromEntries(
    Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_')),
  )
  let project
  try {
    execFileSync('git', ['init', '-q', checkout], { env: gitEnv })
    mkdirSync(join(checkout, 'tools', 'session-watch'), { recursive: true })
    copyFileSync(
      fileURLToPath(
        new URL(
          '../../../tools/session-watch/session-watch.mjs',
          import.meta.url,
        ),
      ),
      watcherCopy,
    )
    // A worktree needs a commit to stand on; no hook and no signing of the machine's own configuration takes part.
    execFileSync(
      'git',
      [
        '-C',
        checkout,
        '-c',
        'user.name=Session watch test',
        '-c',
        'user.email=session-watch@example.invalid',
        '-c',
        'commit.gpgsign=false',
        '-c',
        'core.hooksPath=/dev/null',
        'commit',
        '-q',
        '--allow-empty',
        '-m',
        'start',
      ],
      { env: gitEnv },
    )
    execFileSync(
      'git',
      ['-C', checkout, 'worktree', 'add', '-q', '--detach', worktree],
      { env: gitEnv },
    )
    mkdirSync(join(worktree, 'extension'))

    // Act: the copy names the subfolder's project in a process that inherits the ceiling.
    project = execFileSync(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        'const { projectOf } = await import(process.argv[1]); process.stdout.write(projectOf(process.argv[2]))',
        pathToFileURL(watcherCopy).href,
        join(worktree, 'extension'),
      ],
      {
        encoding: 'utf8',
        env: { ...gitEnv, GIT_CEILING_DIRECTORIES: worktree },
      },
    )
  } finally {
    rmSync(root, { recursive: true, force: true })
  }

  // Assert
  assert.equal(project, 'codebook')
})

// Value: protects=a hook's synchronous sample ending inside Claude Code's 5 s hook limit when git is slow for other projects' folders; fails_when=a lookup keeps its own 4 s limit instead of what the sample's deadline leaves (a 3 s answer then still classifies the folder, so three folders take 9 s and read as Codebook alone), later folders are still asked after the deadline, or the folders left unclassified read as another project (mode shared, two build-running workers) instead of the cautious unknown verdict (one QA VM, one build-running worker); no_claim=the real git, ps, lsof and memory_pressure, and the production deadline of 2.5 s (SESSION_WATCH_GIT_DEADLINE_MS shortens it to 1 s here; scripts stand in for the four commands, the git one runs under the test's own Node)
test('a sample whose Git lookups of other projects run past the deadline stops them there and gives the cautious unknown verdict', () => {
  // Arrange: three Claude Code sessions in three other folders; git answers at once for the watcher's own checkout and after 3 s, past the 1 s deadline, for the others.
  const root = mkdtempSync(join(tmpdir(), 'session-watch-'))
  const binFolder = join(root, 'bin')
  const gitAsked = join(root, 'git-asked.txt')
  const gitAnswered = join(root, 'git-answered.txt')
  mkdirSync(binFolder)
  writeFileSync(gitAsked, '')
  writeFileSync(gitAnswered, '')
  const watcher = fileURLToPath(
    new URL('../../../tools/session-watch/session-watch.mjs', import.meta.url),
  )
  const watcherCheckout = resolve(dirname(realpathSync(watcher)), '..', '..')
  writeFakeCommand(binFolder, 'ps', [
    "echo '100 1 1.0 1024 ttys001 /usr/local/bin/claude'",
    "echo '101 1 1.0 1024 ttys002 /usr/local/bin/claude'",
    "echo '102 1 1.0 1024 ttys003 /usr/local/bin/claude'",
  ])
  // lsof is called as `lsof -a -p <pid> -d cwd -Fn`.
  writeFakeCommand(binFolder, 'lsof', ['echo "n/elsewhere/project-$3"'])
  // Plenty of free memory, so a verdict of mode shared would allow two build-running workers.
  writeFakeCommand(binFolder, 'memory_pressure', [
    "echo 'System-wide memory free percentage: 60%'",
  ])
  // git is called as `git -C <folder> rev-parse …`. A Node script has no child process that could outlive the watcher's timeout.
  const fakeGit = join(binFolder, 'git')
  writeFileSync(
    fakeGit,
    [
      `#!${process.execPath}`,
      "const { appendFileSync } = require('node:fs')",
      'const folder = process.argv[3]',
      `appendFileSync(${JSON.stringify(gitAsked)}, folder + '\\n')`,
      `if (folder === ${JSON.stringify(watcherCheckout)}) process.stdout.write('/own/.git\\n')`,
      'else setTimeout(() => {',
      `  appendFileSync(${JSON.stringify(gitAnswered)}, folder + '\\n')`,
      "  process.stdout.write('/own/.git\\n')",
      '}, 3000)',
      '',
    ].join('\n'),
  )
  chmodSync(fakeGit, 0o755)
  try {
    // Act
    const printed = execFileSync(process.execPath, [watcher, '--print'], {
      encoding: 'utf8',
      env: {
        PATH: binFolder,
        XDG_STATE_HOME: join(root, 'state'),
        SESSION_WATCH_GIT_DEADLINE_MS: '1000',
      },
    })
    const status = JSON.parse(
      readFileSync(
        join(root, 'state', 'codebook', 'session-watch', 'status-v2.json'),
        'utf8',
      ),
    )
    const otherFoldersAsked = readFileSync(gitAsked, 'utf8')
      .split('\n')
      .filter((folder) => folder !== '' && folder !== watcherCheckout)
    const foldersAnswered = readFileSync(gitAnswered, 'utf8')
      .split('\n')
      .filter((folder) => folder !== '')

    // Assert
    assert.match(printed, /: unknown\. Claude Code sessions: 3 /)
    assert.match(printed, /1 QA VM\(s\), at most 1 build-running workers/)
    assert.deepEqual(status.verdict, {
      mode: 'unknown',
      vms: 1,
      buildCap: 1,
      signature: 'unknown|vms=1|cap=1',
    })
    // The first slow lookup is ended at the deadline, before its 3 s answer, and the other two folders are never asked.
    assert.deepEqual(foldersAnswered, [])
    assert.ok(
      otherFoldersAsked.length <= 1,
      `git was asked about ${otherFoldersAsked.length} other folders`,
    )
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

// Value: protects=a hook's synchronous sample ending inside Claude Code's 5 s hook limit when lsof is slow, with the memory it had no time to read told as unknown; fails_when=each read keeps its own 4 s limit (two sessions and the memory read then take 9 s and the hook reports nothing), or memory that was not read is told as 0% free; no_claim=the production deadline of 4 s (SESSION_WATCH_DEADLINE_MS shortens it to 1 s here; scripts stand in for the commands)
test('a sample whose folder reads run past its deadline stops there and says that the free memory is unknown', () => {
  // Arrange: two Claude Code sessions; lsof answers after 3 s, past the 1 s deadline, and memory_pressure notes that it was asked.
  const root = mkdtempSync(join(tmpdir(), 'session-watch-'))
  const binFolder = join(root, 'bin')
  const lsofAnswered = join(root, 'lsof-answered.txt')
  const memoryAsked = join(root, 'memory-asked.txt')
  mkdirSync(binFolder)
  writeFakeCommand(binFolder, 'ps', [
    "echo '100 1 1.0 1024 ttys001 /usr/local/bin/claude'",
    "echo '101 1 1.0 1024 ttys002 /usr/local/bin/claude'",
  ])
  const fakeLsof = join(binFolder, 'lsof')
  writeFileSync(
    fakeLsof,
    `#!${process.execPath}\nsetTimeout(() => require('node:fs').writeFileSync(${JSON.stringify(lsofAnswered)}, ''), 3000)\n`,
  )
  chmodSync(fakeLsof, 0o755)
  writeFakeCommand(binFolder, 'memory_pressure', [
    `echo asked > ${JSON.stringify(memoryAsked)}`,
  ])
  const watcher = fileURLToPath(
    new URL('../../../tools/session-watch/session-watch.mjs', import.meta.url),
  )
  try {
    // Act: the second call reads the stored sample.
    const print = () =>
      execFileSync(process.execPath, [watcher, '--print'], {
        encoding: 'utf8',
        env: {
          PATH: binFolder,
          XDG_STATE_HOME: join(root, 'state'),
          SESSION_WATCH_DEADLINE_MS: '1000',
        },
      })
    const printed = print()
    const printedAgain = print()

    // Assert
    assert.match(printed, /memory free unknown, swap/)
    assert.equal(printedAgain, printed)
    assert.deepEqual(
      {
        lsofAnswered: existsSync(lsofAnswered),
        memoryAsked: existsSync(memoryAsked),
      },
      { lsofAnswered: false, memoryAsked: false },
    )
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

// Value: protects=a hook re-sampling when the host clock went back after a status was saved; fails_when=a stored sample dated ahead of the clock counts as fresh (a negative age passes the stale bound), so the old verdict is announced until the clock catches up; no_claim=the file read and the real clock (the status's time is only compared with the given one)
test('a stored status dated after the current time is not reused, while one dated at the current time is', () => {
  // Arrange
  const now = Date.parse('2026-12-05T12:00:00.000Z')
  const statusSavedAt = (at) => ({
    at,
    sessions: [],
    host: { load1: 4, cores: 16, freePercent: 70, swapUsedMb: 0, qaVms: 0 },
    verdict: {
      mode: 'codebook-alone',
      vms: 2,
      buildCap: 4,
      signature: 'codebook-alone|vms=2|cap=4|others=',
    },
  })

  // Act
  const reusesThirtyMinutesAhead = usableStatus(
    statusSavedAt('2026-12-05T12:30:00.000Z'),
    now,
  )
  const reusesOneSecondAhead = usableStatus(
    statusSavedAt('2026-12-05T12:00:01.000Z'),
    now,
  )
  const reusesSameInstant = usableStatus(
    statusSavedAt('2026-12-05T12:00:00.000Z'),
    now,
  )

  // Assert
  assert.equal(reusesThirtyMinutesAhead, false)
  assert.equal(reusesOneSecondAhead, false)
  assert.equal(reusesSameInstant, true)
})

// Value: protects=--print and the hook announcing the current state after the host clock went back; fails_when=a saved status dated half an hour ahead is read again as the current one, so Codebook alone (two QA VMs) is announced while another session may be running; no_claim=the earlier watcher's status.json (its own test above); a ps that fails stands in for the machine, so the new sample is the unknown verdict
test('--print samples again when the stored status is dated in the future', () => {
  // Arrange: a state folder holding a Codebook-alone status dated half an hour ahead, and a PATH holding only a ps that fails.
  const root = mkdtempSync(join(tmpdir(), 'session-watch-'))
  const binFolder = join(root, 'bin')
  mkdirSync(binFolder)
  writeFakeCommand(binFolder, 'ps', ['exit 1'])
  const stateFolder = join(root, 'state', 'codebook', 'session-watch')
  mkdirSync(stateFolder, { recursive: true })
  writeFileSync(
    join(stateFolder, 'status-v2.json'),
    JSON.stringify({
      at: new Date(Date.now() + 30 * 60 * 1000).toISOString(),
      sessions: [],
      host: { load1: 1, cores: 16, freePercent: 80, swapUsedMb: 0, qaVms: 0 },
      verdict: {
        mode: 'codebook-alone',
        vms: 2,
        buildCap: 4,
        signature: 'codebook-alone|vms=2|cap=4|others=',
      },
    }),
  )
  const watcher = fileURLToPath(
    new URL('../../../tools/session-watch/session-watch.mjs', import.meta.url),
  )
  try {
    // Act
    const printed = execFileSync(process.execPath, [watcher, '--print'], {
      encoding: 'utf8',
      env: { PATH: binFolder, XDG_STATE_HOME: join(root, 'state') },
    })

    // Assert
    assert.match(printed, /: unknown\. The process list could not be read/)
    assert.match(printed, /1 QA VM, at most 1 build-running worker/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
