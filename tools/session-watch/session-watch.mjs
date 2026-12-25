#!/usr/bin/env node
/**
 * Watches what else runs on this Mac so the driving agent sizes QA VMs and parallel work to it (owner, 2026-12-05).
 *
 * The owner works only through Claude Code, so other `claude` sessions tell whether another project is using the
 * machine. Each sample records every Claude Code session (its project from the working directory, its process tree's
 * CPU and memory, heavy tools under it), host load, memory pressure, swap and the QA VMs, then states a verdict:
 * Codebook alone → two QA VMs and a higher build cap; another project → one VM and a lower cap (AGENTS.md Native QA).
 *
 *   node tools/session-watch/session-watch.mjs --sample   launchd every 10 minutes: writes status-v2.json, appends history.jsonl
 *   node tools/session-watch/session-watch.mjs --hook     Claude Code hook (SessionStart, UserPromptSubmit, PostToolUse):
 *                                                         re-samples when the status is older than 10 minutes and prints
 *                                                         hookSpecificOutput.additionalContext only when the verdict changed
 *   node tools/session-watch/session-watch.mjs --print    prints the current verdict line
 *
 * State lives in $XDG_STATE_HOME/codebook/session-watch (default ~/.local/state/codebook/session-watch). Only process
 * names are read (never command lines), so no secret in an argument is ever recorded.
 * $SESSION_WATCH_DEADLINE_MS and $SESSION_WATCH_GIT_DEADLINE_MS replace the defaults of {@link SAMPLE_DEADLINE_MS} and
 * {@link GIT_LOOKUPS_DEADLINE_MS} (the tests shorten them).
 */
import { execFileSync } from 'node:child_process'
import {
  appendFileSync,
  mkdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { cpus, homedir, loadavg } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { performance } from 'node:perf_hooks'
import { fileURLToPath } from 'node:url'

const STALE_MS = 10 * 60 * 1000
// The longest one command may run before its read counts as failed.
const COMMAND_TIMEOUT_MS = 4000
// Every read of one sample ends this long after the sample starts: the hook that may run the sample is killed after 5 s (.claude/settings.json), and this leaves the write and the output 1 s.
const SAMPLE_DEADLINE_MS = Number(process.env.SESSION_WATCH_DEADLINE_MS) || 4000
// Every Git lookup of one sample ends this long after the sample starts, so the reads that follow (memory, swap) keep 1.5 s of the sample's time.
const GIT_LOOKUPS_DEADLINE_MS =
  Number(process.env.SESSION_WATCH_GIT_DEADLINE_MS) || 2500
const HISTORY_LIMIT_BYTES = 2_000_000
const HEAVY_TOOLS = [
  'tsc',
  'esbuild',
  'docker',
  'com.docker.backend',
  'xcodebuild',
  'swift-frontend',
  'cargo',
  'rustc',
  'java',
  'gradle',
  'qemu-system-aarch64',
  'playwright',
  'Google Chrome for Testing',
]
const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
const STATE_DIR = join(
  process.env.XDG_STATE_HOME || join(homedir(), '.local', 'state'),
  'codebook',
  'session-watch',
)
// The status file of this format (the verdict's `signature`): a checkout still on the earlier watcher reads and writes its own `status.json` (the verdict's `key`) and never meets this one. Seen files keep one shared name, as both formats write the same string there.
const STATUS_FILE = 'status-v2.json'
// Variables that make git pick a repository whatever `-C` names, or stop its search above a folder (a ceiling at a checkout's root hides the repository from the checkout's subfolders); a lookup of a folder's own repository runs without them.
const GIT_REPOSITORY_VARIABLES = [
  'GIT_DIR',
  'GIT_WORK_TREE',
  'GIT_COMMON_DIR',
  'GIT_INDEX_FILE',
  'GIT_CEILING_DIRECTORIES',
]

/**
 * Runs a read-only system command and returns its stdout; throws when it fails or exceeds its time limit
 * (`error.code` is `'ETIMEDOUT'` for the limit). Called by {@link createReader} and {@link gitCommonDir}, which differ in what a failure means.
 * @param {string} file - The program.
 * @param {string[]} args - Its arguments.
 * @param {NodeJS.ProcessEnv} env - The child's environment.
 * @param {number} timeoutMs - The limit, in whole milliseconds.
 * @returns {string} stdout.
 * @example read('sysctl', ['-n', 'hw.ncpu'], process.env, 4000) // => '16\n'
 */
const read = (file, args, env, timeoutMs) =>
  execFileSync(file, args, {
    encoding: 'utf8',
    env,
    stdio: ['ignore', 'pipe', 'ignore'],
    timeout: timeoutMs,
  })

/**
 * Makes the reader of one sample's system commands, which all end by the sample's deadline; {@link sample} makes one.
 * @param {number} deadline - When the last read must have ended (`performance.now()` milliseconds).
 * @returns {(file: string, args: string[]) => string | null} Runs a command and returns its stdout, or null when it fails, times out or no time is left, so a failed read never passes for an empty one.
 * @example createReader(performance.now() + 4000)('sysctl', ['-n', 'hw.ncpu']) // => '16\n'
 */
const createReader = (deadline) => (file, args) => {
  const remainingMs = Math.ceil(deadline - performance.now())
  // No read starts once the deadline has passed (a limit of 0 would mean no limit).
  if (remainingMs <= 0) return null
  try {
    return read(
      file,
      args,
      process.env,
      Math.min(COMMAND_TIMEOUT_MS, remainingMs),
    )
  } catch {
    return null
  }
}

/**
 * Parses `ps -Ao pid=,ppid=,pcpu=,rss=,tty=,comm=` output; null when the read failed or listed no process (ps always
 * lists at least itself, so an empty list is a failed read, never an idle machine).
 * @param {string | null} output - The ps stdout, or null when ps failed.
 * @returns {{ pid: number, ppid: number, cpu: number, rssMb: number, tty: string, name: string }[] | null}
 * @example parseProcesses('    1     0   0.4  25600 ??       /sbin/launchd')[0] // => { pid: 1, ppid: 0, cpu: 0.4, rssMb: 25, tty: '??', name: 'launchd' }
 */
export const parseProcesses = (output) => {
  if (output === null) return null
  const processes = output
    .split('\n')
    .map((line) =>
      line.trim().match(/^(\d+)\s+(\d+)\s+([\d.]+)\s+(\d+)\s+(\S+)\s+(.+)$/),
    )
    .filter(Boolean)
    .map(([, pid, ppid, cpu, rss, tty, comm]) => ({
      pid: Number(pid),
      ppid: Number(ppid),
      cpu: Number(cpu),
      rssMb: Math.round(Number(rss) / 1024),
      tty,
      name: basename(comm),
    }))
  return processes.length ? processes : null
}

/**
 * Reads every process as pid, parent, CPU percent, resident MiB, terminal and executable name (no command lines).
 * @param {ReturnType<typeof createReader>} run - The sample's reader.
 * @returns {ReturnType<typeof parseProcesses>} The processes, or null when they could not be read.
 * @example readProcesses(run)?.length // => 812
 */
const readProcesses = (run) =>
  parseProcesses(run('ps', ['-Ao', 'pid=,ppid=,pcpu=,rss=,tty=,comm=']))

/**
 * Picks the interactive Claude Code sessions: `claude` processes with a terminal and no `claude` ancestor. A `claude -p`
 * that a session's script started (no terminal, or under another `claude`) is that session's work, counted in its tree.
 * @param {ReturnType<typeof readProcesses>} processes - All processes.
 * @returns {ReturnType<typeof readProcesses>} The session roots.
 * @example sessionRoots(processes).length // => 1
 */
export const sessionRoots = (processes) => {
  const byPid = new Map(processes.map((entry) => [entry.pid, entry]))
  const hasClaudeAncestor = (entry) => {
    for (
      let parent = byPid.get(entry.ppid);
      parent;
      parent = byPid.get(parent.ppid)
    ) {
      if (parent.name === 'claude') return true
      if (parent.pid <= 1) break
    }
    return false
  }
  return processes.filter(
    (entry) =>
      entry.name === 'claude' &&
      entry.tty !== '??' &&
      !hasClaudeAncestor(entry),
  )
}

/**
 * Returns a process's working directory through lsof, or '' when it cannot be read.
 * @param {number} pid - The process.
 * @param {ReturnType<typeof createReader>} run - The sample's reader.
 * @returns {string} The absolute working directory, or ''.
 * @example workingDirectory(28880, run) // => '/Users/me/laststance/codebook'
 */
const workingDirectory = (pid, run) => {
  const line = (
    run('lsof', ['-a', '-p', String(pid), '-d', 'cwd', '-Fn']) ?? ''
  )
    .split('\n')
    .find((entry) => entry.startsWith('n'))
  return line ? line.slice(1) : ''
}

/**
 * Returns the absolute common Git directory of a folder (shared by a checkout and all its worktrees), '' outside Git
 * or when git fails, and null when git did not answer within its time limit (the folder stays unclassified).
 * @param {string} folder - Any folder.
 * @param {number} [timeoutMs] - How long git may take, in whole milliseconds (default: {@link COMMAND_TIMEOUT_MS}).
 * @returns {string | null} The common Git directory, '', or null on a timeout.
 * @example gitCommonDir('/Users/me/laststance/codebook/.claude/worktrees/x') // => '/Users/me/laststance/codebook/.git'
 */
const gitCommonDir = (folder, timeoutMs = COMMAND_TIMEOUT_MS) => {
  try {
    return read(
      'git',
      ['-C', folder, 'rev-parse', '--path-format=absolute', '--git-common-dir'],
      Object.fromEntries(
        Object.entries(process.env).filter(
          ([name]) => !GIT_REPOSITORY_VARIABLES.includes(name),
        ),
      ),
      timeoutMs,
    ).trim()
  } catch (error) {
    // Only a timeout leaves the folder unclassified; git's own refusal (exit 128 outside a repository) is an answer.
    return error?.code === 'ETIMEDOUT' ? null : ''
  }
}

/**
 * Names the project of a working directory: `codebook` for this repository, its worktrees and, when the watcher runs
 * from a worktree, the checkout the worktree belongs to (same common Git directory); else the path from home.
 * @param {string} cwd - The working directory.
 * @param {(folder: string) => string | null} [commonDirOf] - Resolves a folder's common Git directory, '' or null when it has none (tests pass a stand-in).
 * @returns {string} The project label.
 * @example projectOf('/Users/me/laststance/codebook') // => 'codebook' (also from a worktree's copy of the watcher)
 */
export const projectOf = (cwd, commonDirOf = gitCommonDir) => {
  if (!cwd) return 'unknown'
  if (cwd === REPO_ROOT || cwd.startsWith(REPO_ROOT + '/')) return 'codebook'
  // A checkout and its worktrees share one common Git directory; an unrelated repository has its own.
  const ownCommonDir = commonDirOf(REPO_ROOT)
  if (ownCommonDir && commonDirOf(cwd) === ownCommonDir) return 'codebook'
  return cwd.startsWith(homedir()) ? '~' + cwd.slice(homedir().length) : cwd
}

/**
 * Sums a process tree: CPU, memory, node processes and heavy tools under a root process.
 * @param {number} rootPid - The tree's root.
 * @param {ReturnType<typeof readProcesses>} processes - All processes.
 * @returns {{ cpu: number, rssMb: number, nodes: number, heavy: string[] }}
 * @example treeLoad(28880, processes) // => { cpu: 120.5, rssMb: 2048, nodes: 6, heavy: ['tsc'] }
 */
export const treeLoad = (rootPid, processes) => {
  const children = new Map()
  for (const entry of processes)
    children.set(entry.ppid, [...(children.get(entry.ppid) ?? []), entry])
  const seen = []
  const stack = processes.filter((entry) => entry.pid === rootPid)
  while (stack.length) {
    const entry = stack.pop()
    seen.push(entry)
    stack.push(...(children.get(entry.pid) ?? []))
  }
  return {
    cpu: Math.round(seen.reduce((sum, entry) => sum + entry.cpu, 0)),
    rssMb: seen.reduce((sum, entry) => sum + entry.rssMb, 0),
    nodes: seen.filter((entry) => entry.name === 'node').length,
    heavy: [
      ...new Set(
        seen
          .map((entry) => entry.name)
          .filter((name) => HEAVY_TOOLS.includes(name)),
      ),
    ],
  }
}

/**
 * Limits the build-running workers by who shares the host and what headroom it has; asked by {@link verdict}.
 * @param {boolean} isAlone - No other project's session runs.
 * @param {boolean} hasHeavyOther - Another project's session loads the host.
 * @param {{ load1: number, cores: number, freePercent: number | null }} host - Host headroom; free memory that could not be read (null) counts as little.
 * @returns {1 | 2 | 3 | 4} The most build-running workers at once.
 * @example buildCapFor(true, false, { load1: 6, cores: 16, freePercent: 60 }) // => 4
 */
const buildCapFor = (isAlone, hasHeavyOther, host) => {
  // A saturated host takes one build whoever loads it: work a session detached (background shells, headless browsers) stands under no session's process tree, so only the load shows it.
  if (host.load1 >= host.cores * 2) return 1
  const freePercent = host.freePercent ?? 0
  const roomy = freePercent >= 40 && host.load1 < host.cores * 1.25
  const cap = isAlone ? (roomy ? 4 : 3) : hasHeavyOther ? 1 : 2
  // Little free memory lowers the cap whoever runs.
  return freePercent < 25 ? Math.max(1, cap - 1) : cap
}

/**
 * Decides VM count and build cap from the sessions and host headroom. Unread sessions (null) give the conservative
 * `unknown` verdict: one VM and one build-running worker, never Codebook alone.
 * @param {{ project: string, cpu: number, rssMb: number, heavy: string[] }[] | null} sessions - Claude Code sessions, or null when the process list could not be read or a session's folder could not be classified in time.
 * @param {{ load1: number, cores: number, freePercent: number | null }} host - Host headroom ({@link buildCapFor}).
 * @returns {{ mode: 'codebook-alone' | 'shared' | 'unknown', vms: 1 | 2, buildCap: number, signature: string }}
 * @example verdict([{ project: 'codebook', cpu: 10, rssMb: 800, heavy: [] }], { load1: 6, cores: 16, freePercent: 60 }) // => { mode: 'codebook-alone', vms: 2, buildCap: 4, … }
 */
export const verdict = (sessions, host) => {
  // A failed process read proves nothing about other projects, so it takes the cautious state.
  if (sessions === null)
    return {
      mode: 'unknown',
      vms: 1,
      buildCap: 1,
      signature: 'unknown|vms=1|cap=1',
    }
  const others = sessions.filter((session) => session.project !== 'codebook')
  const mode = others.length === 0 ? 'codebook-alone' : 'shared'
  const heavyOther = others.some(
    (session) =>
      session.cpu > 150 || session.rssMb > 6000 || session.heavy.length > 0,
  )
  const buildCap = buildCapFor(mode === 'codebook-alone', heavyOther, host)
  const vms = mode === 'codebook-alone' ? 2 : 1
  const signature = `${mode}|vms=${vms}|cap=${buildCap}|others=${others
    .map((session) => session.project)
    .sort()
    .join(',')}`
  return { mode, vms, buildCap, signature }
}

/**
 * Takes one sample of sessions, host and VMs, with its verdict. All its reads share one deadline
 * ({@link SAMPLE_DEADLINE_MS} after the sample starts) and its Git lookups an earlier one ({@link GIT_LOOKUPS_DEADLINE_MS}),
 * so a hook that samples synchronously ends before Claude Code kills it; a Git lookup the deadline leaves no time for, or
 * cuts short, gives the cautious `unknown` verdict.
 * @returns {object} The status written to status.json.
 * @example sample().verdict.mode // => 'codebook-alone'
 */
const sample = () => {
  const startedAt = performance.now()
  const lookupDeadline = startedAt + GIT_LOOKUPS_DEADLINE_MS
  const run = createReader(startedAt + SAMPLE_DEADLINE_MS)
  const processes = readProcesses(run)
  // One sample asks git once per folder: the watcher's own checkout is compared with every session's.
  const commonDirs = new Map()
  let lookupUnfinished = false
  const commonDirOf = (folder) => {
    if (!commonDirs.has(folder)) {
      const remainingMs = lookupDeadline - performance.now()
      // No lookup starts once the deadline has passed, and none may run beyond it.
      const dir =
        remainingMs > 0
          ? gitCommonDir(
              folder,
              Math.min(COMMAND_TIMEOUT_MS, Math.ceil(remainingMs)),
            )
          : null
      if (dir === null) lookupUnfinished = true
      commonDirs.set(folder, dir ?? '')
    }
    return commonDirs.get(folder)
  }
  // An unreadable process list keeps sessions null, so the verdict cannot read it as an idle machine.
  const sessions = processes
    ? sessionRoots(processes).map((entry) => {
        const cwd = workingDirectory(entry.pid, run)
        return {
          pid: entry.pid,
          project: projectOf(cwd, commonDirOf),
          ...treeLoad(entry.pid, processes),
        }
      })
    : null
  const freeMatch = (run('memory_pressure', []) ?? '').match(
    /free percentage:\s*(\d+)%/,
  )
  const swapMatch = (run('sysctl', ['vm.swapusage']) ?? '').match(
    /used = ([\d.]+)M/,
  )
  const vmProcesses = (processes ?? []).filter((entry) =>
    entry.name.includes('Virtualization.VirtualMachine'),
  )
  const host = {
    load1: Math.round(loadavg()[0] * 100) / 100,
    cores: cpus().length,
    freePercent: freeMatch ? Number(freeMatch[1]) : null,
    swapUsedMb: swapMatch ? Math.round(Number(swapMatch[1])) : 0,
    qaVms: vmProcesses.length,
    qaVmRssMb: vmProcesses.reduce((sum, entry) => sum + entry.rssMb, 0),
  }
  return {
    at: new Date().toISOString(),
    sessions,
    host,
    // A folder left unclassified may be another project, so the verdict is as cautious as for an unreadable process list.
    verdict: verdict(lookupUnfinished ? null : sessions, host),
  }
}

/**
 * Words the verdict for the driving agent's context.
 * @param {ReturnType<typeof sample>} status - A sample.
 * @returns {string} One factual paragraph.
 * @example describe(status) // => 'Session watch (2026-12-05T08:40:00Z): codebook-alone. …'
 */
export const describe = (status) => {
  const { sessions, host, verdict: decision } = status
  const memoryFree =
    host.freePercent === null ? 'unknown' : `${host.freePercent}%`
  // An unreadable process list is said plainly, with the cautious limits.
  if (sessions === null)
    return `Session watch (${status.at}): unknown. The process list could not be read, so other Claude Code sessions are unknown. Host load ${host.load1} on ${host.cores} cores, memory free ${memoryFree}, swap ${host.swapUsedMb} MiB. AGENTS.md Native QA until the next sample: ${decision.vms} QA VM, at most ${decision.buildCap} build-running worker at once.`
  const others = sessions.filter((session) => session.project !== 'codebook')
  const otherText = others.length
    ? others
        .map(
          (session) =>
            `${session.project} (cpu ${session.cpu}%, ${session.rssMb} MiB${session.heavy.length ? `, ${session.heavy.join('/')}` : ''})`,
        )
        .join('; ')
    : 'none'
  return `Session watch (${status.at}): ${decision.mode}. Claude Code sessions: ${sessions.length} (codebook ${sessions.length - others.length}; other projects: ${otherText}). Host load ${host.load1} on ${host.cores} cores, memory free ${memoryFree}, swap ${host.swapUsedMb} MiB, virtual machines running ${host.qaVms}. AGENTS.md Native QA for this state: ${decision.vms} QA VM(s), at most ${decision.buildCap} build-running workers at once.`
}

/**
 * Writes a sample to the status file ({@link STATUS_FILE}) and history.jsonl (history restarts past its size limit).
 * @returns {ReturnType<typeof sample>} The sample written.
 * @example writeSample().verdict.vms // => 2
 */
const writeSample = () => {
  mkdirSync(STATE_DIR, { recursive: true })
  const status = sample()
  writeFileSync(join(STATE_DIR, STATUS_FILE), JSON.stringify(status, null, 2))
  const history = join(STATE_DIR, 'history.jsonl')
  let size = 0
  try {
    size = statSync(history).size
  } catch {}
  // A history past its limit starts over, so the folder never grows without bound.
  if (size > HISTORY_LIMIT_BYTES) writeFileSync(history, '')
  appendFileSync(
    history,
    JSON.stringify({
      at: status.at,
      verdict: status.verdict.signature,
      load1: status.host.load1,
      free: status.host.freePercent,
      sessions: (status.sessions ?? []).map((s) => ({
        project: s.project,
        cpu: s.cpu,
        rssMb: s.rssMb,
        heavy: s.heavy,
      })),
    }) + '\n',
  )
  return status
}

/**
 * Says whether a stored status can stand for the current one; asked by {@link currentStatus} before it reuses the status file.
 * A status without every field the hook and {@link describe} read (an older watcher's `key` in place of `signature`, or a record cut short) is no current status.
 * @param {unknown} status - The parsed status file.
 * @param {number} nowMs - The current time.
 * @returns {boolean} `true` when the status is dated no later than `nowMs` and younger than the stale bound, and holds the sessions (a list of complete entries, or null for an unread one), the host's numbers and the verdict's mode, VM count, build cap and signature.
 * @example usableStatus({ at: '2026-12-05T08:40:00.000Z', verdict: { signature: 'shared|vms=1|cap=1' } }, Date.parse('2026-12-05T08:41:00.000Z')) // => false (no sessions or host)
 */
export const usableStatus = (status, nowMs) => {
  const isNumber = (value) =>
    typeof value === 'number' && Number.isFinite(value)
  // A sample dated ahead of the clock (the host clock went back after the save) is no fresh sample: its age is negative.
  const isFresh = (ageMs) => ageMs >= 0 && ageMs < STALE_MS
  // Each entry needs what describe() reads of it: the project's name, its load and its heavy tools.
  const isSession = (session) =>
    typeof session?.project === 'string' &&
    isNumber(session.cpu) &&
    isNumber(session.rssMb) &&
    Array.isArray(session.heavy)
  const isHost = (host) =>
    ['load1', 'cores', 'swapUsedMb', 'qaVms'].every((name) =>
      isNumber(host?.[name]),
    ) &&
    // Free memory that could not be read is stored as null.
    (host.freePercent === null || isNumber(host.freePercent))
  return (
    typeof status?.at === 'string' &&
    isFresh(nowMs - Date.parse(status.at)) &&
    (status.sessions === null ||
      (Array.isArray(status.sessions) && status.sessions.every(isSession))) &&
    isHost(status.host) &&
    typeof status.verdict?.mode === 'string' &&
    isNumber(status.verdict.vms) &&
    isNumber(status.verdict.buildCap) &&
    typeof status.verdict.signature === 'string'
  )
}

/**
 * Reads the last status, or samples anew when it is missing, older than the stale bound, or incomplete.
 * @returns {ReturnType<typeof sample>} A current status.
 * @example currentStatus().at // => '2026-12-05T08:40:00.000Z'
 */
const currentStatus = () => {
  try {
    const status = JSON.parse(
      readFileSync(join(STATE_DIR, STATUS_FILE), 'utf8'),
    )
    if (usableStatus(status, Date.now())) return status
  } catch {}
  return writeSample()
}

/**
 * Hook mode: prints additionalContext for the hook's event only when the verdict differs from the last one this session saw.
 * @returns {void}
 * @example // stdin {"session_id":"abc","hook_event_name":"PostToolUse"} → stdout {"hookSpecificOutput":{…}} or nothing
 */
const hook = () => {
  let input = {}
  try {
    input = JSON.parse(readFileSync(0, 'utf8') || '{}')
  } catch {}
  const event = input.hook_event_name || 'PostToolUse'
  const session = String(input.session_id || 'unknown').replace(/[^\w-]/g, '')
  const status = currentStatus()
  const seenPath = join(STATE_DIR, `seen-${session}.txt`)
  let seen = ''
  try {
    seen = readFileSync(seenPath, 'utf8')
  } catch {}
  // Stay silent while nothing changed; a session start always gets the state.
  if (event !== 'SessionStart' && seen === status.verdict.signature) return
  writeFileSync(seenPath, status.verdict.signature)
  process.stdout.write(
    JSON.stringify({
      hookSpecificOutput: {
        hookEventName: event,
        additionalContext: describe(status),
      },
    }),
  )
}

const mode = process.argv[2]
if (mode === '--sample') writeSample()
else if (mode === '--hook') hook()
else if (mode === '--print')
  process.stdout.write(describe(currentStatus()) + '\n')
