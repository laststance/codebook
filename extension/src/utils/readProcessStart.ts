import { readFile } from 'node:fs/promises'

import {
  LINUX_STAT_START_TIME_INDEX,
  MS_PER_MINUTE,
  PROCESS_START_FORMS,
  PROCESS_START_PS_TEXT_MAX_LENGTH,
  PROCESS_START_QUERY_MAX_BYTES,
  PROCESS_START_QUERY_TIMEOUT_MS,
  PROCESS_START_RETRY_AFTER_FAILURE_MS,
  WINDOWS_PROCESS_TABLE_PRECISION_TICKS,
} from '../constants'

import {
  processStartFormHere,
  type ProcessStartFormInputs,
} from './processStartFormHere'
import {
  runBoundedQuery,
  type BoundedQueryOptions,
  type BoundedQueryRunner,
} from './runBoundedQuery'
import {
  windowsPowerShellPath,
  type SystemRootEnvironment,
} from './windowsPowerShellPath'

/** This process's own start as {@link readProcessStart} keeps it: the read that is under way, and the last one that ended with the clock's time at its end. */
type OwnProcessStart = {
  reading?: Promise<string | undefined>
  read?: { start: string | undefined; atMs: number }
}

/** What {@link readProcessStart} reads with; each is the real one unless a caller or a test names its own. `platform` is the system whose query is used, and `readLink` reads the pid namespace a Linux start is named with ({@link ProcessStartFormInputs}). */
export type ProcessStartInputs = ProcessStartFormInputs & {
  /** Reads `/proc/<pid>/stat` as text (Linux). */
  readFile?: (path: string) => Promise<string>
  /** Runs `ps` (macOS) or PowerShell (Windows) without a shell and answers what it printed; it rejects when the query fails, runs too long or prints too much. {@link runBoundedQuery} unless a test names its own. */
  run?: BoundedQueryRunner
  /** The starts one sweep has read so far, by process id; the caller owns it and drops it with its sweep. A kept start is answered only when it equals `expectedStart`, and a kept read that found no start only with `keepsUnreadable`. */
  cache?: Map<number, Promise<string | undefined>>
  /** The start a record names for this process id, which a start kept in `cache` may confirm. */
  expectedStart?: string
  /** Whether a read kept in `cache` that found no start is answered again (no start) instead of a read now: for a caller that counts a process whose start cannot be read as running at every look anyway, as the takeover of a storage lock does through the tries of one write ({@link removeStaleStorageLock}). */
  keepsUnreadable?: boolean
  /** Where this process's own start is kept; the one of this module unless a test names its own. */
  ownStart?: OwnProcessStart
  /** A clock that no correction of the wall clock moves (milliseconds), by which a failed read of this process's own start is read again. */
  now?: () => number
  /** How long one start query may run before it is ended (milliseconds); {@link PROCESS_START_QUERY_TIMEOUT_MS} unless a caller names its own: {@link PhpRunFolder}, whose run cannot go on without the start, and a test that waits for a real PowerShell that starts cold. */
  queryTimeoutMs?: number
  /** Ends the query before its time bound, once its caller no longer needs the start, which then counts as unreadable. Not for this process's own start: every caller shares that one read. */
  signal?: AbortSignal
  /** The environment the Windows system root is read from (`SystemRoot`, then `windir`), under which PowerShell is started by its full path ({@link windowsPowerShellPath}); `process.env` unless a test names its own. */
  environment?: SystemRootEnvironment
}

/** A reader of a process's start as the storage judgements take one: {@link readProcessStart}, one that adds its caller's cache, or a test's own. */
export type ProcessStartReader = typeof readProcessStart

/** One line of printable ASCII of at most {@link PROCESS_START_PS_TEXT_MAX_LENGTH} characters, as `ps -o lstart=` prints a start in the C locale. */
const PS_START_LINE = new RegExp(
  `^[\\x20-\\x7e]{1,${PROCESS_START_PS_TEXT_MAX_LENGTH}}$`,
)
/** A UTC time in the round-trip form PowerShell's `ToString('o')` prints, with its whole seconds and its fraction as groups; an error text never has it. */
const WINDOWS_UTC_START = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d+))?Z$/
/** What the Windows start query prints before a creation time it read from the process table (Win32_Process) because PowerShell may not read the process's start. */
const PROCESS_TABLE_MARK = 'wmi:'
/** A creation time as WMI's DMTF text names it (`yyyymmddHHMMSS.mmmmmm` and the offset from UTC in minutes with its sign), with its date and time fields, its microseconds, the offset's sign and the offset as groups; an error text never has it. */
const WMI_CREATION_TIME =
  /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})\.(\d{6})([+-])(\d{3})$/
/** How many digits of a second a Windows start counts: 100 ns ticks. */
const WINDOWS_TICK_DIGITS = 7
/** How many 100 ns ticks a millisecond has. */
const WINDOWS_TICKS_PER_MILLISECOND = 10_000n
/** Only digits, as the kernel writes the start time of a process in clock ticks. */
const CLOCK_TICKS = /^\d+$/

/** This process's own start, the only start kept beyond one sweep: it cannot change while the process runs. */
const ownProcessStart: OwnProcessStart = {}

/**
 * Gives the bounds of one start query: a query that runs longer or prints more is ended, with a signal no process can ignore; called by {@link macStartOf} and {@link windowsStartOf} for the query they run.
 * @param inputs - The bounds of {@link ProcessStartInputs} a caller may name (`queryTimeoutMs`, `signal`).
 * @returns The options of the query: the caller's time bound, or {@link PROCESS_START_QUERY_TIMEOUT_MS}; {@link PROCESS_START_QUERY_MAX_BYTES}; the signal `SIGKILL`; no console window on Windows; and the caller's abort signal, if it names one.
 * @example
 * queryBoundsOf({})                         // => { timeout: 3_000, maxBuffer: 1_024, killSignal: 'SIGKILL', windowsHide: true }
 * queryBoundsOf({ queryTimeoutMs: 30_000 }) // => { timeout: 30_000, maxBuffer: 1_024, killSignal: 'SIGKILL', windowsHide: true }
 */
function queryBoundsOf(
  inputs: Pick<ProcessStartInputs, 'queryTimeoutMs' | 'signal'>,
): BoundedQueryOptions {
  return {
    timeout: inputs.queryTimeoutMs ?? PROCESS_START_QUERY_TIMEOUT_MS,
    maxBuffer: PROCESS_START_QUERY_MAX_BYTES,
    killSignal: 'SIGKILL',
    windowsHide: true,
    ...(inputs.signal && { signal: inputs.signal }),
  }
}

/** Reads a file as text; the file read of {@link linuxStartOf} unless a test names its own. @example await readText('/proc/4242/stat') // => '4242 (node) S 1 …' */
const readText: NonNullable<ProcessStartInputs['readFile']> = (path) =>
  readFile(path, 'utf8')

/** The clock no correction of the wall clock moves; the clock of {@link readOwnProcessStart} unless a test names its own. @example monotonicNow() // => 5234.5 */
const monotonicNow: NonNullable<ProcessStartInputs['now']> = () =>
  performance.now()

/**
 * Reads the start time out of the text of `/proc/<pid>/stat`; called by {@link linuxStartOf}.
 * @param stat - The file's text. Its second field, the command name, is in parentheses and may itself hold spaces and parentheses.
 * @returns
 * - Field 22, the start in clock ticks since the boot, as its digits
 * - `undefined` for a text without a command name, with too few fields, or whose field 22 is not a number
 * @example
 * startTicksInLinuxStat('4242 (node) S 1 4242 4242 0 -1 4194304 496 0 0 0 0 0 0 0 20 0 11 0 16362446 1 1') // => '16362446'
 * startTicksInLinuxStat('4242 (node) S 1')                                                              // => undefined
 */
function startTicksInLinuxStat(stat: string): string | undefined {
  const nameEnd = stat.lastIndexOf(')')
  if (nameEnd === -1) return undefined
  // The fields are counted after the last ")": a command name can hold any text, also ") S 1".
  const ticks = stat
    .slice(nameEnd + 1)
    .trim()
    .split(' ')[LINUX_STAT_START_TIME_INDEX]
  return ticks !== undefined && CLOCK_TICKS.test(ticks) ? ticks : undefined
}

/**
 * Reads when a process began from the kernel's own record of it; the query of {@link START_QUERIES} on Linux.
 * The start is named with the pid namespace it was read in ({@link processStartFormHere}): the same process id and the same clock tick in another namespace of this kernel are another process.
 * @param pid - A positive safe integer.
 * @param inputs - The file read and the read of the namespace link of {@link ProcessStartInputs}.
 * @returns `linux@<namespace>:<ticks>` with what {@link startTicksInLinuxStat} reads in `/proc/<pid>/stat`, or `linux:<ticks>` when the namespace cannot be read; `undefined` when the stat holds no start.
 * @throws What the file read rejects with, for example when no process has the id.
 * @example
 * await linuxStartOf(4242, {}) // => 'linux@4026531836:16362446'
 */
async function linuxStartOf(
  pid: number,
  inputs: ProcessStartInputs,
): Promise<string | undefined> {
  const ticks = startTicksInLinuxStat(
    await (inputs.readFile ?? readText)(`/proc/${pid}/stat`),
  )
  if (ticks === undefined) return undefined
  const form = processStartFormHere({
    platform: 'linux',
    readLink: inputs.readLink,
  })
  return `${form}:${ticks}`
}

/**
 * Asks `ps` when a process began; the query of {@link START_QUERIES} on macOS.
 * The answer is printed in the C locale and in UTC, because `ps` prints it in the asking process's locale and time zone, and two windows with different ones must read the same text.
 * @param pid - A positive safe integer.
 * @param inputs - The runner and the time bound of {@link ProcessStartInputs}.
 * @returns `ps:<text>` for one printable line of at most {@link PROCESS_START_PS_TEXT_MAX_LENGTH} characters; `undefined` for any other answer.
 * @throws What the runner rejects with: `ps` ended with an error (no such process), ran too long or printed too much.
 * @example
 * await macStartOf(4242, {}) // => 'ps:Mon Oct  5 09:12:33 2026'
 */
async function macStartOf(
  pid: number,
  inputs: ProcessStartInputs,
): Promise<string | undefined> {
  const { stdout } = await (inputs.run ?? runBoundedQuery)(
    '/bin/ps',
    ['-o', 'lstart=', '-p', `${pid}`],
    { ...queryBoundsOf(inputs), env: { LC_ALL: 'C', TZ: 'UTC' } },
  )
  const text = stdout.trim()
  return PS_START_LINE.test(text)
    ? `${PROCESS_START_FORMS.darwin}:${text}`
    : undefined
}

/**
 * Counts a UTC time in round-trip form in 100 ns ticks since the epoch, so two Windows times of different precision can be compared; called by {@link startOfProcessTableTime}.
 * @param utcText - The time as PowerShell's `ToString('o')` prints it.
 * @returns The ticks; `undefined` for a text that is no such time.
 * @example
 * windowsTicksOf('2026-10-05T09:12:33.1234567Z') // => 17911915531234567n
 * windowsTicksOf('sometime')                     // => undefined
 */
function windowsTicksOf(utcText: string): bigint | undefined {
  const parts = WINDOWS_UTC_START.exec(utcText)
  const secondsMs = parts ? Date.parse(`${parts[1]}Z`) : Number.NaN
  if (!parts || !Number.isFinite(secondsMs)) return undefined
  const fraction = (parts[2] ?? '')
    .padEnd(WINDOWS_TICK_DIGITS, '0')
    .slice(0, WINDOWS_TICK_DIGITS)
  return BigInt(secondsMs) * WINDOWS_TICKS_PER_MILLISECOND + BigInt(fraction)
}

/**
 * Converts a creation time of the Windows process table, as WMI names it, to the round-trip UTC form of every other Windows start; called by {@link windowsStartOf} for the answer of the query's fall-back ({@link windowsStartCommand}).
 * Why: WMI names the time in local digits with the offset from UTC it used for them, so the time is taken back to UTC by that very offset. Win32_Process's provider (`cimwin32.dll`) sets the time through the WMI provider framework (`CInstance::SetDateTime` of `framedynos.dll`), which asks `WBEMTime::GetLocalOffsetForDate` once for the UTC creation time, adds that offset to it for the digits and prints the same offset, so the digits less the offset are the UTC time also where that offset is wrong for the date. A conversion by the time zone's rules would give the repeated hour at the end of daylight saving time one offset only, and a process created in the other half of that hour would be named an hour off.
 * @param creation - The creation time as WMI's DMTF text, `yyyymmddHHMMSS.mmmmmm` followed by the sign and the minutes of its offset from UTC.
 * @returns The time in UTC to the 100 ns, its last digit `0` (the table names microseconds); `undefined` for a text of another shape and for a date or a time out of range.
 * @example
 * utcTimeOfWmiCreation('20261025013000.123456+060') // => '2026-10-25T00:30:00.1234560Z'
 * utcTimeOfWmiCreation('20261025013000.123456+000') // => '2026-10-25T01:30:00.1234560Z'
 * utcTimeOfWmiCreation('2026-10-25T00:30:00.1234560Z') // => undefined
 */
function utcTimeOfWmiCreation(creation: string): string | undefined {
  const parts = WMI_CREATION_TIME.exec(creation)
  if (!parts) return undefined
  const [, year, month, day, hour, minute, second, microseconds] = parts
  const digits = `${year}-${month}-${day}T${hour}:${minute}:${second}`
  const digitsAsUtcMs = Date.parse(`${digits}Z`)
  // A field out of its range (a 13th month, a 30th of February) names no time.
  if (
    !Number.isFinite(digitsAsUtcMs) ||
    new Date(digitsAsUtcMs).toISOString().slice(0, 19) !== digits
  )
    return undefined
  // The digits are the time at the named offset: UTC lies that many minutes earlier east of Greenwich and later west of it.
  const offsetMs =
    (parts[8] === '-' ? -1 : 1) * Number(parts[9]) * MS_PER_MINUTE
  const utc = `${new Date(digitsAsUtcMs - offsetMs).toISOString().slice(0, 19)}.${microseconds}0Z`
  return WINDOWS_UTC_START.test(utc) ? utc : undefined
}

/**
 * Names a process by the creation time the Windows process table gave for it; called by {@link windowsStartOf} when PowerShell may not read the process's start (a process of another user, or one run as administrator) and fell back to Win32_Process.
 * Why: the table names the time to the microsecond, while every start a record keeps was read to the 100 ns, by its own process. The table's time therefore confirms a recorded start that lies less than {@link WINDOWS_PROCESS_TABLE_PRECISION_TICKS} ticks from it, and is answered as that start, so the comparison of the caller finds it equal; any other start is answered as the table names it, which no recorded start equals.
 * A caller that keeps reads for several records of one process id therefore keeps them by the start each record expects too, as a recordings list does ({@link ProcessStartsOfList}): a read for one record's start would answer another record by the table's time, which confirms no other start (Cycle 0047 row 236). {@link readThroughCache} reads again for a start that differs from a kept one.
 * @param creation - The creation time in round-trip UTC form, as {@link utcTimeOfWmiCreation} converted it.
 * @param expectedStart - The start a record names for this process id, when the caller has one.
 * @returns `expectedStart` when it is a Windows start of the same microsecond; otherwise `win:<creation>`.
 * @example
 * startOfProcessTableTime('2026-10-05T09:12:33.1234560Z', 'win:2026-10-05T09:12:33.1234567Z') // => 'win:2026-10-05T09:12:33.1234567Z'
 * startOfProcessTableTime('2026-10-05T09:12:33.1234560Z', undefined)                          // => 'win:2026-10-05T09:12:33.1234560Z'
 */
function startOfProcessTableTime(
  creation: string,
  expectedStart: string | undefined,
): string {
  const form = `${PROCESS_START_FORMS.win32}:`
  const creationTicks = windowsTicksOf(creation)
  const expectedTicks = expectedStart?.startsWith(form)
    ? windowsTicksOf(expectedStart.slice(form.length))
    : undefined
  // Only a Windows start of the same microsecond is confirmed; a start of another form or without a time never is.
  if (
    expectedStart !== undefined &&
    creationTicks !== undefined &&
    expectedTicks !== undefined
  ) {
    const differenceTicks = expectedTicks - creationTicks
    const precisionTicks = BigInt(WINDOWS_PROCESS_TABLE_PRECISION_TICKS)
    if (differenceTicks > -precisionTicks && differenceTicks < precisionTicks)
      return expectedStart
  }
  return `${form}${creation}`
}

/**
 * Builds the PowerShell command that asks when a process was created: the process's start, and where this user may not read it (a process of another user, or one run as administrator), its creation time from the process table (Win32_Process through WMI, `Get-WmiObject` of Windows PowerShell 5.1), marked with {@link PROCESS_TABLE_MARK}; called by {@link windowsStartOf}.
 * Why: one query answers both, within the bound of one start query; a process id that names no process ends the query with an error before the process table is asked. The creation time is printed as WMI's DMTF text, in local digits with the offset from UTC they were written with, and is converted here by that offset ({@link utcTimeOfWmiCreation}): PowerShell's own conversion of a local time to UTC gives the repeated hour at the end of daylight saving time one offset only.
 * @param pid - A positive safe integer; it is the only part of the command that varies.
 * @returns The text of `-Command`.
 * @example
 * windowsStartCommand(4242) // => "$process = Get-Process -Id 4242 -ErrorAction Stop; try { … } … 'wmi:' + (Get-WmiObject -Class Win32_Process -Filter 'ProcessId=4242' -ErrorAction Stop).CreationDate }"
 */
function windowsStartCommand(pid: number): string {
  return [
    `$process = Get-Process -Id ${pid} -ErrorAction Stop`,
    'try { $start = $process.StartTime } catch { $start = $null }',
    `if ($null -ne $start) { $start.ToUniversalTime().ToString('o') } else { '${PROCESS_TABLE_MARK}' + (Get-WmiObject -Class Win32_Process -Filter 'ProcessId=${pid}' -ErrorAction Stop).CreationDate }`,
  ].join('; ')
}

/**
 * Asks PowerShell when a process was created; the query of {@link START_QUERIES} on Windows.
 * PowerShell is started by its full path under the system root ({@link windowsPowerShellPath}); without a system root no program is started and the start is unknown. Where this user may not read the process's start, the same query reads its creation time from the process table ({@link windowsStartCommand}), so a process id that went to a process of another user does not keep a dead editor's lock for as long as that process runs.
 * @param pid - A positive safe integer; it is the only part of the arguments that varies.
 * @param inputs - The runner, the time bound, the environment and the expected start of {@link ProcessStartInputs}.
 * @returns `win:<text>` for a UTC time in round-trip form; for a creation time of the process table, converted to UTC by its own offset ({@link utcTimeOfWmiCreation}), what {@link startOfProcessTableTime} names; `undefined` for any other answer, for example the localized error text PowerShell prints for a process id that names no process.
 * @throws What the runner rejects with: PowerShell is missing or blocked, ended with an error, ran too long or printed too much; and the refusal when neither `SystemRoot` nor `windir` names the Windows folder.
 * @example
 * await windowsStartOf(4242, {}) // => 'win:2026-10-05T09:12:33.1234567Z'
 */
async function windowsStartOf(
  pid: number,
  inputs: ProcessStartInputs,
): Promise<string | undefined> {
  const powerShell = windowsPowerShellPath(inputs.environment)
  // Without a system root PowerShell's folder is unknown; no other folder is searched for it, and the start stays unknown.
  if (powerShell === undefined)
    throw new Error(
      'The start query was not started: neither SystemRoot nor windir names the Windows folder.',
    )
  const { stdout } = await (inputs.run ?? runBoundedQuery)(
    powerShell,
    ['-NoProfile', '-NonInteractive', '-Command', windowsStartCommand(pid)],
    queryBoundsOf(inputs),
  )
  const text = stdout.trim()
  if (WINDOWS_UTC_START.test(text))
    return `${PROCESS_START_FORMS.win32}:${text}`
  // A creation time read from the process table names the process to the microsecond only, in WMI's text with its offset from UTC.
  const creation = text.startsWith(PROCESS_TABLE_MARK)
    ? utcTimeOfWmiCreation(text.slice(PROCESS_TABLE_MARK.length))
    : undefined
  return creation !== undefined
    ? startOfProcessTableTime(creation, inputs.expectedStart)
    : undefined
}

/** The query of each system on which a process's start can be read; every other system has none. */
const START_QUERIES: Partial<
  Record<
    NodeJS.Platform,
    (pid: number, inputs: ProcessStartInputs) => Promise<string | undefined>
  >
> = { linux: linuxStartOf, darwin: macStartOf, win32: windowsStartOf }

/**
 * Asks the system now when a process began; called by {@link readThroughCache} for a start that no kept one answers, and by {@link shareOwnRead}.
 * @param pid - A positive safe integer.
 * @param inputs - The platform, the file read, the runner and the query's time bound of {@link ProcessStartInputs}.
 * @returns The start with its form as prefix (`linux@<namespace>:`, `ps:`, `win:`); `undefined` when no process has the id, when the read or the query fails or runs longer than its bound, and on any other platform. Nothing here throws.
 * @example
 * await queryProcessStart(4242, {}) // => 'linux@4026531836:16362446'
 */
async function queryProcessStart(
  pid: number,
  inputs: ProcessStartInputs,
): Promise<string | undefined> {
  try {
    return await START_QUERIES[inputs.platform ?? process.platform]?.(
      pid,
      inputs,
    )
  } catch {
    // A start that cannot be read is no start; the caller then judges the process by what it has.
    return undefined
  }
}

/**
 * Says whether the last read of this process's own start still answers; called by {@link readOwnProcessStart} before it reads.
 * @param read - The last read that ended; `undefined` before the first.
 * @param nowMs - The clock's time now.
 * @returns The read while it holds: one that gave a start for good, one that failed for {@link PROCESS_START_RETRY_AFTER_FAILURE_MS}. `undefined` before the first read and once a failed one is due again.
 * @example
 * heldOwnRead({ start: 'linux:16362446', atMs: 0 }, 3_600_000) // => { start: 'linux:16362446', atMs: 0 }
 * heldOwnRead({ start: undefined, atMs: 0 }, 59_999)           // => { start: undefined, atMs: 0 }
 * heldOwnRead({ start: undefined, atMs: 0 }, 60_000)           // => undefined
 */
function heldOwnRead(
  read: OwnProcessStart['read'],
  nowMs: number,
): OwnProcessStart['read'] {
  if (read === undefined || read.start !== undefined) return read
  return nowMs - read.atMs < PROCESS_START_RETRY_AFTER_FAILURE_MS
    ? read
    : undefined
}

/**
 * Reads this process's own start, once for all callers that ask while the read is under way, and keeps the answer; called by {@link readOwnProcessStart} when no kept read answers.
 * @param kept - Where the start is kept.
 * @param now - The clock by which the read's end is noted.
 * @param inputs - The platform, the file read and the runner of {@link ProcessStartInputs}.
 * @returns The read that is under way.
 * @example
 * await shareOwnRead(ownProcessStart, monotonicNow, {}) // => 'linux@4026531836:16362446'
 */
function shareOwnRead(
  kept: OwnProcessStart,
  now: NonNullable<ProcessStartInputs['now']>,
  inputs: ProcessStartInputs,
): Promise<string | undefined> {
  kept.reading ??= queryProcessStart(process.pid, inputs).then((start) => {
    kept.read = { start, atMs: now() }
    kept.reading = undefined
    return start
  })
  return kept.reading
}

/**
 * Gives this process's own start, read once and kept; called by {@link readProcessStart} for `process.pid`, which is what {@link currentStorageOwner} records in every lock, claim and descriptor.
 * A start that was read is kept for the process. A failed read is kept for {@link PROCESS_START_RETRY_AFTER_FAILURE_MS} and then made again, so a machine whose query fails is not asked at every storage lock.
 * @param inputs - The inputs of {@link ProcessStartInputs}; `ownStart` and `now` are a test's own state and clock.
 * @returns This process's start, or `undefined` while it cannot be read. Callers that ask while a read is under way share that read.
 * @example
 * await readOwnProcessStart({}) // => 'linux@4026531836:16362446', and no second read is made for the same answer later
 */
function readOwnProcessStart(
  inputs: ProcessStartInputs,
): Promise<string | undefined> {
  const kept = inputs.ownStart ?? ownProcessStart,
    now = inputs.now ?? monotonicNow
  const held = heldOwnRead(kept.read, now())
  if (held) return Promise.resolve(held.start)
  return shareOwnRead(kept, now, inputs)
}

/**
 * Reads another process's start for a caller that may keep the starts of its sweep; called by {@link readProcessStart} for every process id but this process's own.
 * A kept start that equals `expectedStart` is answered: it confirms the recorded process. Every other start is read now and kept, so a start that differs from the record, which calls its owner gone, is always one read at this look. A kept answer can therefore only keep an owner running: a process id that went to another process after its read is taken for the recorded process until the caller drops its cache (the safe direction: what the record holds stays). With `keepsUnreadable`, a kept read that found no start is answered too, since the caller counts that process as running anyway. A caller without a cache keeps nothing.
 * @param pid - A positive safe integer.
 * @param inputs - The cache, the expected start, `keepsUnreadable`, the platform, the file read and the runner of {@link ProcessStartInputs}.
 * @returns The kept start when it equals the expected one; no start when the kept read found none and the caller keeps such a read; else the start the system names now.
 * @example
 * await readThroughCache(4242, { cache, expectedStart: 'linux@4026531836:16362446' })                          // => 'linux@4026531836:16362446'
 * await readThroughCache(4242, { cache, expectedStart: 'linux@4026531836:16362446', keepsUnreadable: true }) // => undefined, not read again, after a read of it failed
 */
async function readThroughCache(
  pid: number,
  inputs: ProcessStartInputs,
): Promise<string | undefined> {
  const cache = inputs.cache ?? new Map<number, Promise<string | undefined>>()
  const kept = cache.get(pid)
  const keptStart = await kept
  // A kept start confirms the recorded process; a kept read without a start answers again only for a caller that counts it as running anyway.
  if (
    kept !== undefined &&
    (keptStart === undefined
      ? inputs.keepsUnreadable === true
      : keptStart === inputs.expectedStart)
  )
    return keptStart
  const liveStart = queryProcessStart(pid, inputs)
  cache.set(pid, liveStart)
  return liveStart
}

/**
 * Reads when the process with an id began, as a text that is compared for equality only, so that a process id that is in use again is not taken for the process a storage lock, a takeover claim, a connection descriptor or a profile marker recorded; called by {@link currentStorageOwner} for this process, by {@link isRecordedOwnerGone} for a recorded owner and by {@link readLiveWikiUpdateMarker} for the owner of a marker it verifies; the sweeps and claims between them hand it on with their caches.
 *
 * Linux reads field 22 of `/proc/<pid>/stat` and names it with the pid namespace it was read in ({@link processStartFormHere}); macOS asks `/bin/ps -o lstart=` in the C locale and UTC; Windows asks PowerShell, started by its full path under the system root, for the creation time in UTC, and, where this user may not read it, for the creation time the process table names, to the microsecond, in WMI's text with its offset from UTC, by which it is converted to UTC, and which confirms a recorded start of the same microsecond. A query is bounded by {@link PROCESS_START_QUERY_TIMEOUT_MS}, or by the time its caller names, and by {@link PROCESS_START_QUERY_MAX_BYTES}.
 * A read of `process.pid` answers this process's own start, which is kept once the system has answered it and is not asked for again; a read that failed is kept for {@link PROCESS_START_RETRY_AFTER_FAILURE_MS} and then made again, as often as it fails ({@link readOwnProcessStart}).
 * With a `cache`, a kept start is answered when it equals `expectedStart`, and with `keepsUnreadable` a kept read that found no start: a kept answer only keeps the recorded process running, also after its process id went to another process, until the caller drops the cache. Every other start is read now, so an owner is never called gone by a start of an earlier look ({@link readThroughCache}).
 *
 * @param pid - The process id a record names. One that is not a positive safe integer reaches neither a path nor a command line.
 * @param inputs - The platform, the file read, the read of the namespace link, the runner, the query's time bound, the environment that names the Windows system root and a caller's cache; the real ones when left out.
 * @returns
 * - The start with its form as prefix: `linux@<namespace>:<ticks>` (`linux:<ticks>` when the namespace cannot be read), `ps:<text>`, `win:<UTC time>`
 * - `undefined` when no process has the id, when the read or the query fails, runs too long or answers something that is no start, and on any other platform; nothing here throws
 * @example
 * await readProcessStart(4242)                                               // => 'linux@4026531836:16362446'
 * await readProcessStart(4242, { cache, expectedStart: 'linux@4026531836:16362446' })   // => 'linux@4026531836:16362446', read once for the sweep that owns `cache`
 * await readProcessStart(-1)                                                 // => undefined
 */
export async function readProcessStart(
  pid: number,
  inputs: ProcessStartInputs = {},
): Promise<string | undefined> {
  if (!Number.isSafeInteger(pid) || pid <= 0) return undefined
  if (pid === process.pid) return readOwnProcessStart(inputs)
  return readThroughCache(pid, inputs)
}
