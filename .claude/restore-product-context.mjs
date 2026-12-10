import { randomBytes } from 'node:crypto'
import {
  mkdir,
  open,
  readFile,
  rename,
  unlink,
  writeFile,
} from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join } from 'node:path'
import { fileURLToPath } from 'node:url'

// Antigravity PreInvocation payloads include lastUserInput, so keep a generous cap that still bounds memory.
const MAX_INPUT_BYTES = 2 * 1024 * 1024
// Claude Code injects hook context of up to 10,000 characters whole; longer text arrives only as a 2,000-character preview.
const MAX_CONTEXT_CHARS = 10_000
// The sections every restored context carries verbatim; the rest of AGENTS.md is read from disk.
const RESTORED_SECTIONS = ['## Mandatory entry', '## Standing directions']
// Fixed chunk size for incremental scans of Antigravity's transcript.jsonl.
const TRANSCRIPT_CHUNK_BYTES = 64 * 1024
// Compaction checkpoint entries are small (truncated_fields caps content); skip oversized tool-output lines without buffering them.
const MAX_CHECKPOINT_LINE_BYTES = 1024 * 1024
const CHECKPOINT_MARKER = Buffer.from('"CHECKPOINT"')
const ANTIGRAVITY_STATE_FILE = 'restore-product-context-state.json'

/**
 * Returns one `## ` section of AGENTS.md, from its heading to the next `## ` heading.
 *
 * Why: the restored context carries only the sections that order the re-entry and keep the owner's scope, so it stays within Claude Code's inline hook context limit.
 * Lines are split on LF or CRLF (a Git for Windows checkout) and a heading matches despite trailing spaces or tabs; the section's own lines keep their trailing spaces, so a Markdown hard break is restored verbatim (F268).
 * Caller: {@link readRestoredContext}.
 *
 * @param instructions - The current AGENTS.md text.
 * @param heading - The `## ` heading line.
 * @returns The section text without trailing blank lines, or `undefined` when the heading is missing (renamed or removed).
 * @example
 * sectionOf('# A\r\n\r\n## Mandatory entry \r\n\r\nRead.\r\n\r\n## Next\r\n', '## Mandatory entry') // => '## Mandatory entry\n\nRead.'
 */
function sectionOf(instructions, heading) {
  const lines = instructions.split(/\r?\n/)
  // Only the heading is compared without its trailing spaces; the section's lines are restored as they are, a Markdown hard break included.
  const start = lines.findIndex((line) => line.trimEnd() === heading)
  if (start === -1) return undefined
  const next = lines.findIndex(
    (line, index) => index > start && line.startsWith('## '),
  )
  return [heading, ...lines.slice(start + 1, next === -1 ? lines.length : next)]
    .join('\n')
    .trimEnd()
}

/**
 * Reads AGENTS.md beside this hook and builds the compaction re-entry context within {@link MAX_CONTEXT_CHARS}.
 *
 * Why: both Claude Code and Antigravity must receive the exact same owner re-entry rule and verbatim sections after compaction.
 * Caller: {@link restoreProductContext} and {@link handleAntigravityPreInvocation}.
 *
 * @returns The restored context text ready to inject.
 * @throws When AGENTS.md cannot be read.
 * @example
 * await readRestoredContext() // => 'CODEBOOK: RESTORE PRODUCT CONTEXT AFTER COMPACTION\n\n...'
 */
async function readRestoredContext() {
  const root = fileURLToPath(new URL('../', import.meta.url))
  const instructions = await readFile(
    new URL('../AGENTS.md', import.meta.url),
    'utf8',
  )
  const rule = [
    'CODEBOOK: RESTORE PRODUCT CONTEXT AFTER COMPACTION',
    `Repository root: ${root}`,
    "The owner's most important rule: before any other work after this compaction, whatever the task, read PRODUCT_GOAL.md in full, every line, and open the approved PNG (assets/codebook-product-spec-v9.png) with an image-viewing tool and check its identity against PRODUCT_GOAL.md's Design target; then read the active cycle Issue (the open Issue with the label `cycle`) with its comments. AGENTS.md is loaded into context automatically as project instructions; read it from disk only when its text is not in your context or it changed on disk since the session began. A compacted summary or this reminder is not evidence of those reads or of the image inspection.",
    'Reconcile the current source and affected acceptance gaps, then resume the latest owner-authorized task. Preserve pending owner instructions and any explicit pause; this reminder grants no additional work scope.',
  ]
  const found = RESTORED_SECTIONS.map((heading) => ({
    heading,
    text: sectionOf(instructions, heading),
  }))
  const missing = found.filter((section) => section.text === undefined)
  const sections = found.flatMap((section) =>
    section.text === undefined ? [] : [section.text],
  )
  // A renamed or removed section must never leave the owner's rule unprinted: the rule goes out, with the sections that were found, and names what is missing.
  const missingNote = missing.length
    ? [
        `AGENTS.md has no ${missing.map((section) => section.heading.slice(3)).join(' or ')} section under that exact heading; read AGENTS.md in full on disk now.`,
      ]
    : []
  const full = [
    ...rule,
    ...missingNote,
    'These AGENTS.md sections follow verbatim; the whole file is in your project instructions (read it on disk when it is not), and its relative links resolve from the repository root:',
    ...sections,
  ].join('\n\n')
  // A grown AGENTS.md must never push the rule out of the inline context: keep the rule and point to the file.
  const context =
    full.length <= MAX_CONTEXT_CHARS
      ? full
      : [
          ...rule,
          ...missingNote,
          `AGENTS.md's ${RESTORED_SECTIONS.map((heading) => heading.slice(3)).join(' and ')} sections exceed this reminder's ${MAX_CONTEXT_CHARS}-character limit; read them in AGENTS.md on disk now.`,
        ].join('\n\n')
  if (missing.length)
    process.stderr.write(
      `Codebook context restoration: AGENTS.md is missing its ${missing.map((section) => section.heading.slice(3)).join(' and ')} section.\n`,
    )
  return context
}

/**
 * Reads stdin as UTF-8 up to `maxBytes`, rejecting oversized payloads before buffering them unboundedly.
 *
 * Why: hook payloads arrive on stdin and must be bounded to protect against runaway input.
 * Caller: {@link restoreProductContext}.
 *
 * @param maxBytes - Maximum accepted byte count.
 * @returns The decoded UTF-8 input string.
 * @throws When the payload exceeds `maxBytes`.
 * @example
 * await readStdin(2 * 1024 * 1024) // => '{"hook_event_name":"SessionStart","source":"compact"}'
 */
async function readStdin(maxBytes) {
  const chunks = []
  let totalBytes = 0
  for await (const chunk of process.stdin) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    totalBytes += buffer.length
    if (totalBytes > maxBytes)
      throw new Error('Hook input exceeds 2 MiB.')
    chunks.push(buffer)
  }
  return Buffer.concat(chunks).toString('utf8')
}

/**
 * Expands a leading `~/` and validates that a hook-supplied path is a non-empty absolute path without NUL bytes.
 *
 * Why: Antigravity docs show `~/` paths in some payloads and relative or malformed paths should never be read or written.
 * Caller: {@link handleAntigravityPreInvocation}.
 *
 * @param value - Candidate path from the hook JSON payload.
 * @returns The resolved absolute path, or `undefined` when invalid.
 * @example
 * resolveAbsoluteHookPath('/tmp/transcript.jsonl') // => '/tmp/transcript.jsonl'
 */
function resolveAbsoluteHookPath(value) {
  if (typeof value !== 'string' || value.length === 0 || value.includes('\0'))
    return undefined
  const expanded =
    value === '~'
      ? homedir()
      : value.startsWith('~/') || value.startsWith('~\\')
        ? join(homedir(), value.slice(2))
        : value
  return isAbsolute(expanded) ? expanded : undefined
}

/**
 * Reads the persisted Antigravity scan state, falling back to an empty cursor when missing or corrupt.
 *
 * Why: PreInvocation fires before every model call; tracking the scanned byte offset and last seen checkpoint step keeps checks fast and prevents duplicate injections.
 * Caller: {@link handleAntigravityPreInvocation}.
 *
 * @param statePath - Path to the conversation's scratch state JSON file.
 * @returns The validated `{ lastByteOffset, lastCheckpointStepIndex }` state.
 * @example
 * await readAntigravityState('/tmp/brain/id/scratch/restore-product-context-state.json')
 * // => { lastByteOffset: 0, lastCheckpointStepIndex: -1 }
 */
async function readAntigravityState(statePath) {
  try {
    const parsed = JSON.parse(await readFile(statePath, 'utf8'))
    if (
      Number.isSafeInteger(parsed?.lastByteOffset) &&
      parsed.lastByteOffset >= 0 &&
      Number.isSafeInteger(parsed?.lastCheckpointStepIndex) &&
      parsed.lastCheckpointStepIndex >= -1
    ) {
      return {
        lastByteOffset: parsed.lastByteOffset,
        lastCheckpointStepIndex: parsed.lastCheckpointStepIndex,
      }
    }
  } catch {
    // Missing or malformed state restarts from byte 0 without failing the hook.
  }
  return { lastByteOffset: 0, lastCheckpointStepIndex: -1 }
}

/**
 * Atomically writes the Antigravity scan state to `statePath`.
 *
 * Why: atomic temp-file rename prevents a half-written state file from corrupting later PreInvocation checks.
 * Caller: {@link handleAntigravityPreInvocation}.
 *
 * @param statePath - Destination path under `artifactDirectoryPath/scratch/`.
 * @param state - Cursor `{ lastByteOffset, lastCheckpointStepIndex }` to persist.
 * @returns Resolves once the file is renamed into place.
 * @throws When the directory or file cannot be written.
 * @example
 * await writeAntigravityState('/tmp/scratch/state.json', { lastByteOffset: 128, lastCheckpointStepIndex: 42 })
 */
async function writeAntigravityState(statePath, state) {
  await mkdir(dirname(statePath), { recursive: true })
  const tmpPath = `${statePath}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`
  try {
    await writeFile(tmpPath, JSON.stringify(state) + '\n', {
      encoding: 'utf8',
      mode: 0o600,
    })
    await rename(tmpPath, statePath)
  } catch (error) {
    await unlink(tmpPath).catch(() => {})
    throw error
  }
}

/**
 * Extracts `step_index` from a completed Antigravity compaction `CHECKPOINT` JSONL line.
 *
 * Why: checking raw bytes for `"CHECKPOINT"` skips JSON parsing for almost every transcript line while still validating exact JSON fields.
 * Caller: {@link scanTranscriptCheckpoints}.
 *
 * @param lineBuffer - One complete newline-delimited line from `transcript.jsonl`.
 * @returns The non-negative integer `step_index`, or `undefined` if the line is not a completed checkpoint.
 * @example
 * parseCheckpointStepIndex(Buffer.from('{"type":"CHECKPOINT","status":"DONE","step_index":42}')) // => 42
 */
function parseCheckpointStepIndex(lineBuffer) {
  if (!lineBuffer.includes(CHECKPOINT_MARKER)) return undefined
  let entry
  try {
    entry = JSON.parse(lineBuffer.toString('utf8'))
  } catch {
    return undefined
  }
  if (entry?.type !== 'CHECKPOINT') return undefined
  // Ignore in-flight or non-DONE checkpoints if Antigravity ever logs intermediate statuses.
  if (entry.status !== undefined && entry.status !== 'DONE') return undefined
  if (
    typeof entry.step_index !== 'number' ||
    !Number.isSafeInteger(entry.step_index) ||
    entry.step_index < 0
  )
    return undefined
  return entry.step_index
}

/**
 * Scans complete lines appended to Antigravity's `transcript.jsonl` since `fromByteOffset` for compaction checkpoints.
 *
 * Why: PreInvocation runs on every model call; reading only newly appended complete lines stays O(delta) and leaves partial trailing writes for the next call.
 * Caller: {@link handleAntigravityPreInvocation}.
 *
 * @param transcriptPath - Absolute path to `transcript.jsonl`.
 * @param fromByteOffset - Byte offset already scanned in previous calls.
 * @returns `{ nextByteOffset, latestCheckpointStepIndex, reset, missing }`.
 * @throws When reading the transcript fails with an error other than `ENOENT`.
 * @example
 * await scanTranscriptCheckpoints('/tmp/transcript.jsonl', 0)
 * // => { nextByteOffset: 512, latestCheckpointStepIndex: 42, reset: false, missing: false }
 */
async function scanTranscriptCheckpoints(transcriptPath, fromByteOffset) {
  let handle
  try {
    handle = await open(transcriptPath, 'r')
  } catch (error) {
    // A brand-new session can invoke PreInvocation before transcript.jsonl exists on disk.
    if (error?.code === 'ENOENT')
      return {
        nextByteOffset: fromByteOffset,
        latestCheckpointStepIndex: -1,
        reset: false,
        missing: true,
      }
    throw error
  }
  try {
    const { size } = await handle.stat()
    // If the transcript shrank or was replaced, restart from byte 0 and reset the seen checkpoint watermark.
    const reset = fromByteOffset > size
    let position = reset ? 0 : fromByteOffset
    if (position === size)
      return {
        nextByteOffset: size,
        latestCheckpointStepIndex: -1,
        reset,
        missing: false,
      }
    const chunk = Buffer.allocUnsafe(TRANSCRIPT_CHUNK_BYTES)
    let nextByteOffset = position
    let latestCheckpointStepIndex = -1
    let lineParts = []
    let lineBytes = 0
    let discardingLine = false
    while (position < size) {
      const toRead = Math.min(chunk.length, size - position)
      const { bytesRead } = await handle.read(chunk, 0, toRead, position)
      if (bytesRead === 0) break
      let cursor = 0
      while (cursor < bytesRead) {
        const newlineIndex = chunk.indexOf(0x0a, cursor)
        const hasNewline = newlineIndex !== -1 && newlineIndex < bytesRead
        const end = hasNewline ? newlineIndex : bytesRead
        const sliceLength = end - cursor
        if (!discardingLine && sliceLength > 0) {
          if (lineBytes + sliceLength <= MAX_CHECKPOINT_LINE_BYTES) {
            // Copy out of the reused read buffer so subsequent chunk reads do not overwrite earlier line fragments.
            lineParts.push(Buffer.from(chunk.subarray(cursor, end)))
            lineBytes += sliceLength
          } else {
            discardingLine = true
            lineParts = []
            lineBytes = 0
          }
        }
        if (hasNewline) {
          if (!discardingLine && lineBytes > 0) {
            const lineBuffer =
              lineParts.length === 1
                ? lineParts[0]
                : Buffer.concat(lineParts, lineBytes)
            const stepIndex = parseCheckpointStepIndex(lineBuffer)
            if (
              stepIndex !== undefined &&
              stepIndex > latestCheckpointStepIndex
            )
              latestCheckpointStepIndex = stepIndex
          }
          lineParts = []
          lineBytes = 0
          discardingLine = false
          nextByteOffset = position + newlineIndex + 1
          cursor = newlineIndex + 1
        } else {
          cursor = bytesRead
        }
      }
      position += bytesRead
    }
    return {
      nextByteOffset,
      latestCheckpointStepIndex,
      reset,
      missing: false,
    }
  } finally {
    await handle.close()
  }
}

/**
 * Handles an Antigravity `PreInvocation` hook event, injecting the restored context once per compaction checkpoint.
 *
 * Why: Antigravity exposes `PreInvocation` rather than a compaction-specific event; detecting new `CHECKPOINT` steps in `transcript.jsonl` reproduces the post-compaction reminder once per compaction.
 * Caller: {@link restoreProductContext}.
 *
 * @param event - Parsed Antigravity `PreInvocation` hook payload.
 * @returns Resolves after emitting the strict protojson hook result on stdout.
 * @throws When AGENTS.md cannot be read or state/transcript I/O fails unexpectedly.
 * @example
 * // stdin {"hookEventName":"PreInvocation","transcriptPath":"/tmp/t.jsonl","artifactDirectoryPath":"/tmp/a"}
 * // => stdout {"injectSteps":[{"systemMessage":{"systemMessage":"..."}}]} or {}
 */
async function handleAntigravityPreInvocation(event) {
  const transcriptPath = resolveAbsoluteHookPath(event.transcriptPath)
  const artifactDirectoryPath = resolveAbsoluteHookPath(
    event.artifactDirectoryPath,
  )
  if (!transcriptPath || !artifactDirectoryPath) {
    process.stdout.write('{}\n')
    return
  }
  const statePath = join(
    artifactDirectoryPath,
    'scratch',
    ANTIGRAVITY_STATE_FILE,
  )
  const state = await readAntigravityState(statePath)
  const scan = await scanTranscriptCheckpoints(
    transcriptPath,
    state.lastByteOffset,
  )
  if (scan.missing) {
    process.stdout.write('{}\n')
    return
  }
  const baselineCheckpoint = scan.reset ? -1 : state.lastCheckpointStepIndex
  if (scan.latestCheckpointStepIndex > baselineCheckpoint) {
    // Build context before advancing state so a transient AGENTS.md read failure can retry on the next invocation.
    const context = await readRestoredContext()
    await writeAntigravityState(statePath, {
      lastByteOffset: scan.nextByteOffset,
      lastCheckpointStepIndex: scan.latestCheckpointStepIndex,
    })
    process.stdout.write(
      JSON.stringify({
        injectSteps: [
          {
            systemMessage: {
              systemMessage: context,
            },
          },
        ],
      }) + '\n',
    )
    return
  }
  if (scan.nextByteOffset !== state.lastByteOffset || scan.reset) {
    await writeAntigravityState(statePath, {
      lastByteOffset: scan.nextByteOffset,
      lastCheckpointStepIndex: baselineCheckpoint,
    })
  }
  process.stdout.write('{}\n')
}

/** Supplies the owner's re-entry rule and current repository instructions after compaction. Called by the Claude Code SessionStart (`compact`) hook and the Antigravity `PreInvocation` hook. @example echo '{"hook_event_name":"SessionStart","source":"compact"}' | node .claude/restore-product-context.mjs */
async function restoreProductContext() {
  const input = await readStdin(MAX_INPUT_BYTES)
  const event = JSON.parse(input)
  if (event?.hookEventName === 'PreInvocation') {
    await handleAntigravityPreInvocation(event)
    return
  }
  if (event?.hook_event_name !== 'SessionStart' || event.source !== 'compact')
    return
  const context = await readRestoredContext()
  process.stdout.write(
    JSON.stringify({
      hookSpecificOutput: {
        hookEventName: 'SessionStart',
        additionalContext: context,
      },
    }) + '\n',
  )
}

restoreProductContext().catch((error) => {
  process.stderr.write(
    `Codebook context restoration failed: ${error.message}\n`,
  )
  process.exitCode = 1
})
