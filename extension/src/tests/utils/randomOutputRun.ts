import { EventEmitter } from 'node:events'
import type { Readable } from 'node:stream'

import {
  NODE_SERVER_OUTPUT_PENDING_LIMIT_BYTES,
  PROCESS_OUTPUT_EVENT_LIMIT_CHARS,
} from '../../constants'
import {
  captureProcessOutput,
  type ProcessOutputEvent,
} from '../../utils/captureProcessOutput'
import { expandLearnerSecretForms } from '../../utils/expandLearnerSecretForms'
import { maskRunSecrets } from '../../utils/maskRunSecrets'

type Channel = ProcessOutputEvent['channel']

/** What one random server prints and when: `pieces` cuts lines at any byte, `server` writes whole lines, some of them long, and cuts only where a pipe is full. */
export type RandomServerKind = 'pieces' | 'server'

const CHANNELS = ['stdout', 'stderr'] as const
const HOME = '/Users/yaeko'
const STORAGE = `${HOME}/Library/codebook-private`
const LAUNCH_VALUE = `${HOME}/ext/baseline-switch.mjs`
/** The color codes of the printed lines. A mask stands in front of the codes of what it hides, so texts are compared without them. */
const COLOR_CODES = /\u001b\[\d+m/g
/** What one read of a full pipe gives. */
const PIPE_READ_BYTES = 65_536
/** No word of the printed lines holds a character of a hidden value beside these. */
const HIDDEN_CHARACTERS = 'QXZWVKJ0123456789'
/** The characters of a session that is shown, because nobody names it and its output is no longer held: none of them is a part of a hidden value. */
const SHOWN_CHARACTERS = 'BCDFGHLMNPRSTbcdfghlmnprst'

/** A small random generator, so a seed always prints the same server. */
function randomFrom(seed: number) {
  let state = seed
  const next = (): number => {
    state = (state + 0x6d2b79f5) | 0
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state)
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296
  }
  const below = (limit: number): number => Math.floor(next() * limit)
  return {
    chance: (share: number): boolean => next() < share,
    below,
    pick: <Value>(values: readonly Value[]): Value =>
      values[below(values.length)]!,
  }
}

type Random = ReturnType<typeof randomFrom>

/** Makes a value the run hides, of a length that cookies and tokens have. It begins with a letter: after a second of silence the digit of a color code that a chunk ends in could be the beginning of one that begins with it, and is masked too. */
function randomValue(
  random: Random,
  extra = '',
  characters = HIDDEN_CHARACTERS,
): string {
  const length = random.pick([8, 12, 24, 32, 64, 300])
  const rest = Array.from({ length: length - 1 }, () =>
    extra !== '' && random.chance(0.1)
      ? random.pick([...extra])
      : random.pick([...characters]),
  )
  return `${characters.charAt(0)}${rest.join('')}`
}

/** The lines a random server prints about a value and beside it. */
function randomLine(
  random: Random,
  kind: RandomServerKind,
  values: readonly string[],
): string {
  const value = (): string => {
    const raw = random.pick(values)
    return random.pick([
      raw,
      encodeURIComponent(raw),
      JSON.stringify(raw).slice(1, -1),
    ])
  }
  const lines = [
    (): string => `has ${value()} in it`,
    (): string => `${value()}${value()}`,
    (): string => `at ${HOME}/app/x.ts`,
    (): string => `in ${STORAGE}/f`,
    (): string => `preload ${LAUNCH_VALUE}`,
    (): string => '\u001b[32msaved\u001b[39m café 😀',
    (): string => 'some plain words of a log',
    // Once in a while more than any wait may hold.
    (): string =>
      `rows ${'of a table '.repeat(kind === 'server' && random.chance(0.03) ? 100_000 : 3)}`,
    (): string => `rows ${'of a table '.repeat(random.below(40))}`,
    (): string => `Cookie: theme=dark; sid=${value()}`,
    // A header list on lines of its own: what stands before a part of one line can change how the part reads, and only its place in that line is then unsure.
    (): string => `made ${value()}\n[ 'Set-Cookie', [\n  'id=${value()}',\n] ]`,
    // A dump that fills a pipe more than once.
    (): string =>
      kind === 'server' && random.chance(0.1)
        ? `dump ${`{"id": ${value()}, "name": "a row"} `.repeat(600)}`
        : 'GET /items 200',
  ]
  return random.pick(lines)()
}

/** What becomes of the output that waits for an answer: the answer names the value, nobody ever does and the output is dropped, or it is shown all the same. */
type WaitEnd = 'named' | 'dropped' | 'shown'

/** One stretch of a random server's life: it prints while no answer is awaited, or while one is that ends as `waitEnd` says. */
type Phase = {
  /** The session the server makes in it; only one that prints while an answer is awaited does. */
  session: string
  waitEnd?: WaitEnd
  writes: Record<Channel, string[]>
}

/**
 * Plans what a random server prints from phase to phase. Each write is a line that begins with a mark (`<n>`), by which its place is found again; some leave their line open for the next one, and a word may begin in one phase and end in the next.
 */
function randomPhases(
  random: Random,
  kind: RandomServerKind,
  known: readonly string[],
): Phase[] {
  const values = [...known]
  const phases: Phase[] = []
  let marks = 0
  const isLineOpen = { stdout: false, stderr: false }
  /** The end of a word that began in the phase before, for the channel's next write. */
  const restOfWord = { stdout: '', stderr: '' }
  const isFirstAwaited = random.chance(0.5)
  const plans = Array.from({ length: 1 + random.below(5) }, (_, phase) => {
    const waitEnd = random.pick([
      'named',
      'dropped',
      'dropped',
      'shown',
    ] as const)
    return {
      ...((phase % 2 === 0) === isFirstAwaited ? { waitEnd } : {}),
      session: randomValue(
        random,
        '.-_',
        waitEnd === 'shown' ? SHOWN_CHARACTERS : HIDDEN_CHARACTERS,
      ),
    }
  })
  for (const [phase, { waitEnd, session }] of plans.entries()) {
    const isAwaited = waitEnd !== undefined
    const nextSession = plans[phase + 1]?.session
    const writes: Phase['writes'] = { stdout: [], stderr: [] }
    for (const channel of CHANNELS) {
      for (let line = 1 + random.below(5); line > 0; line--) {
        const begin = `${restOfWord[channel]}${isLineOpen[channel] ? '\n' : ''}`
        const end = random.chance(0.85) ? '\n' : random.pick([' ', ''])
        writes[channel].push(
          `${begin}<${++marks}> ${randomLine(random, kind, isAwaited ? [...values, session, session] : values)}${end}`,
        )
        restOfWord[channel] = ''
        isLineOpen[channel] = end === ''
      }
      // The next phase ends the word that this one leaves: a label before the session it prints, or the rest of this one's.
      if (nextSession === undefined || random.chance(0.5)) continue
      const cut = 1 + random.below(session.length - 1)
      writes[channel].push(
        `${isLineOpen[channel] ? '\n' : ''}<${++marks}> made ${isAwaited ? session.slice(0, cut) : 'session:'}`,
      )
      restOfWord[channel] = isAwaited ? session.slice(cut) : nextSession
      isLineOpen[channel] = true
    }
    if (waitEnd === 'named') values.push(session)
    phases.push({ session, writes, ...(waitEnd ? { waitEnd } : {}) })
  }
  return phases
}

/** Cuts what a channel prints as its pipe hands it over. */
function chunksOf(
  random: Random,
  kind: RandomServerKind,
  writes: readonly string[],
): Buffer[] {
  const parts = kind === 'server' ? writes : [writes.join('')]
  const largest = kind === 'server' ? PIPE_READ_BYTES : 1 + random.below(60)
  return parts.flatMap((part) => {
    const bytes = Buffer.from(part)
    const chunks: Buffer[] = []
    for (let start = 0; start < bytes.length;) {
      const length = kind === 'server' ? largest : 1 + random.below(largest)
      chunks.push(bytes.subarray(start, start + length))
      start += length
    }
    return chunks
  })
}

/** Whether a shown text is the printed one with masks and the words for private folders in place of some of its parts, at least up to `settledEnd`: only what follows may still wait. */
function isExplained(
  shown: string,
  printed: string,
  settledEnd: number,
): boolean {
  const literals = shown
    .replaceAll(COLOR_CODES, '')
    .split(/\[masked\]\n?|~|<storage>/)
  let place = 0
  return literals.every((literal, index) => {
    if (index === 0) {
      place = literal.length
      return printed.startsWith(literal) && isLongEnough(literals, place)
    }
    if (index === literals.length - 1) {
      const last = printed.lastIndexOf(literal)
      return last >= place && last + literal.length >= settledEnd
    }
    const found = printed.indexOf(literal, place)
    place = found + literal.length
    return found >= 0
  })

  /** A text without any mask has to reach the settled end by itself. */
  function isLongEnough(parts: readonly string[], length: number): boolean {
    return parts.length > 1 || length >= settledEnd
  }
}

/** Moves a server's time by hand and fires its timers in their order. */
function handDrivenTime() {
  let nowMs = 0
  const timers = new Map<object, { at: number; callback: () => void }>()
  return {
    now: (): number => nowMs,
    schedule: (callback: () => void, delayMs: number): (() => void) => {
      const key = {}
      timers.set(key, { at: nowMs + delayMs, callback })
      return () => timers.delete(key)
    },
    pending: (): number => timers.size,
    advance: (milliseconds: number): void => {
      const until = nowMs + milliseconds
      for (;;) {
        const [due] = [...timers]
          .filter(([, { at }]) => at <= until)
          .sort(([, left], [, right]) => left.at - right.at)
        if (!due) break
        const [key, { at, callback }] = due
        timers.delete(key)
        nowMs = Math.max(nowMs, at)
        callback()
      }
      nowMs = until
    },
  }
}

/** One text a run showed, or a report it made between them. */
type Shown = { by: Channel | 'run'; text: string; elapsedMs: number }

/** Joins what one channel showed. */
function shownOn(shown: readonly Shown[], channel: Channel): string {
  return shown
    .filter(({ by }) => by === channel)
    .map(({ text }) => text)
    .join('')
}

/** Lists the marks and reports in the order they are shown, each by the event it begins in. */
function shownNames(shown: readonly Shown[]): string[] {
  const names: { name: string; event: number; at: number }[] = []
  for (const channel of CHANNELS) {
    // A mark may lie across two events, so the channel is read as one text.
    let text = ''
    const starts: { at: number; event: number }[] = []
    shown.forEach((entry, event) => {
      if (entry.by !== channel) return
      starts.push({ at: text.length, event })
      text += entry.text
    })
    for (const { 0: name, index } of text.matchAll(/<\d+>/g)) {
      const event = starts.filter(({ at }) => at <= index).at(-1)!.event
      names.push({ name, event, at: index })
    }
  }
  shown.forEach(({ by, text }, event) => {
    if (by === 'run') names.push({ name: text, event, at: 0 })
  })
  return names
    .sort((left, right) => left.event - right.event || left.at - right.at)
    .map(({ name }) => name)
}

/** Names what is shown twice, in front of something that arrived before it, or at a time before the one ahead of it. */
function misplaced(
  shown: readonly Shown[],
  arrivals: readonly string[],
): string[] {
  const names = shownNames(shown)
  const inOrder = [...names].sort(
    (left, right) => arrivals.indexOf(left) - arrivals.indexOf(right),
  )
  const times = shown
    .filter(({ by }) => by !== 'run')
    .map(({ elapsedMs }) => elapsedMs)
  // Output that is hidden may be dropped on purpose; a report never is.
  const lostReports = arrivals.filter(
    (name) => name.startsWith('report ') && !names.includes(name),
  )
  return [
    ...lostReports.map((name) => `${name} is not shown`),
    ...(new Set(names).size < names.length ? ['a line is shown twice'] : []),
    ...(names.join() === inOrder.join()
      ? []
      : ['a line or a report is out of its place']),
    ...(times.every((time, index) => time >= (times[index - 1] ?? 0))
      ? []
      : ['the time of an event goes back']),
  ]
}

/**
 * Lets a random server print through the real capture of a run that hides values, and compares what is shown with everything it printed. The run awaits an answer now and then; it names the server's session, or never comes, and in any moment the run lets go or drops what waits.
 *
 * Why it exists: a value, a place or a line can be lost at any cut of any chunk, beside anything the other channel or the run did meanwhile; no list of written cases holds them all. Called by the test of {@link captureProcessOutput} for a few hundred seeds, and by hand for many more.
 * @param seed - Which server; the same seed prints the same one.
 * @param kind - How its output is cut ({@link RandomServerKind}).
 * @param setClock - Replaces the clock the capture reads, in milliseconds since the launch.
 * @returns What is wrong, each as one sentence; an empty list when nothing is.
 * @example compareRandomOutput(1, 'pieces', setClock) // => []
 */
export function compareRandomOutput(
  seed: number,
  kind: RandomServerKind,
  setClock: (now: () => number) => void,
): string[] {
  const random = randomFrom(seed)
  const time = handDrivenTime()
  setClock(time.now)
  const known = [randomValue(random), randomValue(random, '&/%+="é😀')]
  const phases = randomPhases(random, kind, known)
  const secrets = new Set(known)
  let forms = [...expandLearnerSecretForms(secrets, true)]
  let isAwaited = false
  const shown: Shown[] = []
  const wrong: string[] = []
  let turnBytes = 0
  const streams = { stdout: new EventEmitter(), stderr: new EventEmitter() }
  const capture = captureProcessOutput(
    // The capture only listens to its streams.
    streams as unknown as Record<Channel, Readable>,
    {
      startedAt: 0n,
      keepsArrivalOrder: true,
      onOutput: ({ channel, text, elapsedMs }) => {
        turnBytes += Buffer.byteLength(text)
        shown.push({ by: channel, text, elapsedMs })
      },
      // No delivery settles in one long turn, so each turn is measured below.
      pendingLimitBytes: Number.POSITIVE_INFINITY,
      overflowMessage: '',
      failurePrefix: 'failed',
      privateRoots: { storage: [STORAGE], home: [HOME] },
      fixedValues: [LAUNCH_VALUE],
      scheduleRootRelease: time.schedule,
      knownValues: {
        mask: (text) => maskRunSecrets(text, new Set(forms)),
        holdback: () =>
          isAwaited
            ? Number.POSITIVE_INFINITY
            : Math.max(...forms.map(({ length }) => length)),
        forms: () => forms,
        onWithheld: () => undefined,
      },
    },
  )
  /** Does one step of the server or the run, which may give out no more than a delivery takes at once. */
  const step = (action: () => void): void => {
    turnBytes = 0
    action()
    if (turnBytes > NODE_SERVER_OUTPUT_PENDING_LIMIT_BYTES)
      wrong.push('more is shown at once than a run takes')
  }
  const texts = {
    stdout: phases.flatMap(({ writes }) => writes.stdout).join(''),
    stderr: phases.flatMap(({ writes }) => writes.stderr).join(''),
  }
  const marks = { stdout: marksOf(texts.stdout), stderr: marksOf(texts.stderr) }
  const arrivedBytes = { stdout: 0, stderr: 0 }
  /** The marks and the reports in the order they arrived; a mark that is cut in two arrives with its first part. */
  const arrivals: string[] = []
  const arrive = (channel: Channel, chunk: Buffer): void => {
    arrivedBytes[channel] += chunk.length
    while ((marks[channel][0]?.start ?? Infinity) < arrivedBytes[channel])
      arrivals.push(marks[channel].shift()!.name)
    step(() => streams[channel].emit('data', chunk))
  }
  /** Compares each channel with what arrived of it; while the server lives, an unfinished line may still wait for its rest. */
  const compare = (when: string, isOver: boolean): void => {
    for (const channel of CHANNELS) {
      const printed = Buffer.from(texts[channel])
        .subarray(0, arrivedBytes[channel])
        .toString()
        // The end may be a part of a character or of a color code.
        .replace(/\ufffd+$|\u001b(?:\[\d*)?$/, '')
        .replaceAll(COLOR_CODES, '')
      const settledEnd = isOver ? printed.length : printed.lastIndexOf('\n') + 1
      if (!isExplained(shownOn(shown, channel), printed, settledEnd))
        wrong.push(`${channel} does not show what was printed ${when}`)
    }
  }
  const report = (): void => {
    const name = `report ${arrivals.length}`
    arrivals.push(name)
    step(() =>
      capture.reportInOrder(() =>
        shown.push({ by: 'run', text: name, elapsedMs: 0 }),
      ),
    )
  }
  const isBusy = random.chance(0.5)
  /** Lets the server print one phase, its two channels in any order. */
  const print = ({ writes }: Phase): void => {
    const chunks = {
      stdout: chunksOf(random, kind, writes.stdout),
      stderr: chunksOf(random, kind, writes.stderr),
    }
    while (chunks.stdout.length + chunks.stderr.length > 0) {
      if (random.chance(0.1)) report()
      // A run lets go, or drops, whatever waits at any time: another request of it ended.
      if (random.chance(0.03)) step(() => capture.releaseHeld())
      if (random.chance(0.03)) step(() => capture.dropHeld())
      const channel = random.pick(
        CHANNELS.filter((name) => chunks[name].length > 0),
      )
      arrive(channel, chunks[channel].shift()!)
      const pauses = isBusy ? [0, 0, 1, 5] : [1, 20, 60, 400, 1_500]
      step(() => time.advance(random.pick(pauses)))
      // Now and then the server stays silent for longer than a text may wait.
      if (isAwaited || !random.chance(0.05)) continue
      step(() => time.advance(4_000))
      compare('after 4 s of silence', false)
    }
  }
  /** Ends the wait for an answer as the phase says. */
  const endWait = ({ waitEnd, session }: Phase): void => {
    if (waitEnd === 'named') secrets.add(session)
    forms = [...expandLearnerSecretForms(secrets, true)]
    isAwaited = false
    step(() =>
      waitEnd === 'dropped' ? capture.dropHeld() : capture.releaseHeld(),
    )
  }
  const endChannels = (): void => {
    for (const channel of CHANNELS)
      step(() => {
        streams[channel].emit('end')
        streams[channel].emit('close')
      })
  }
  const diesInWait = random.chance(0.5)
  for (const [index, phase] of phases.entries()) {
    isAwaited = phase.waitEnd !== undefined
    print(phase)
    // A server may die while its answer is awaited, before the run learns that none comes.
    if (index === phases.length - 1 && diesInWait) endChannels()
    if (isAwaited) endWait(phase)
  }
  if (!diesInWait) endChannels()
  compare('at the end', true)
  const failure = capture.failure()
  if (failure) wrong.push(failure.message)
  if (time.pending() > 0) wrong.push('a timer outlives the capture')
  const all = shownOn(shown, 'stdout') + shownOn(shown, 'stderr')
  if (all.includes('\ufffd')) wrong.push('a character is cut')
  if (shown.some(({ text }) => cutsColorCode(text)))
    wrong.push('a color code is cut')
  const hidden = phases
    .filter(({ waitEnd }) => waitEnd === 'named' || waitEnd === 'dropped')
    .map(({ session }) => session)
  for (const value of [...known, 'yaeko', 'codebook-private', 'baseline'])
    if (showsPartOf(all, value)) wrong.push(`a part of ${value} is shown`)
  for (const session of hidden)
    if (showsPartOf(all, session))
      wrong.push(`a part of the session ${session} is shown`)
  return [...wrong, ...misplaced(shown, arrivals)]
}

/** Finds the marks of a printed text, each with the byte it begins at. */
function marksOf(text: string): { name: string; start: number }[] {
  let bytes = 0
  let end = 0
  return [...text.matchAll(/<\d+>/g)].map(({ 0: name, index }) => {
    bytes += Buffer.byteLength(text.slice(end, index))
    end = index
    return { name, start: bytes }
  })
}

/** Whether an event holds only a part of a color code; one that is as long as an event can be may end in any place. */
function cutsColorCode(text: string): boolean {
  return (
    text.length < PROCESS_OUTPUT_EVENT_LIMIT_CHARS &&
    text.replaceAll(COLOR_CODES, '').includes('\u001b')
  )
}

/** Whether a text shows five characters of a value next to each other. */
function showsPartOf(text: string, value: string): boolean {
  for (let start = 0; start + 5 <= value.length; start++)
    if (text.includes(value.slice(start, start + 5))) return true
  return false
}
