import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  appendFileSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
// Claude Code sets CLAUDE_PROJECT_DIR to the project root without a trailing slash.
const projectDirectory = resolve(root)
const script = fileURLToPath(
  new URL('./restore-product-context.mjs', import.meta.url),
)
const compactEvent = JSON.stringify({
  hook_event_name: 'SessionStart',
  source: 'compact',
})

/** Reads one `## ` section of an AGENTS.md text the way a reader sees it: heading to the next `## ` heading. */
function agentsSection(text, heading) {
  const lines = text.split('\n')
  const start = lines.indexOf(heading)
  const next = lines.findIndex(
    (line, index) => index > start && line.startsWith('## '),
  )
  return lines.slice(start, next).join('\n').trimEnd()
}

/** Runs a copy of the hook beside a temporary AGENTS.md, as the repository layout places them. */
function runHookBeside(agentsText) {
  const directory = mkdtempSync(join(tmpdir(), 'codebook-restore-'))
  try {
    mkdirSync(join(directory, '.claude'))
    copyFileSync(
      script,
      join(directory, '.claude', 'restore-product-context.mjs'),
    )
    writeFileSync(join(directory, 'AGENTS.md'), agentsText)
    return spawnSync(
      process.execPath,
      [join(directory, '.claude', 'restore-product-context.mjs')],
      { input: compactEvent, encoding: 'utf8' },
    )
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
}

// Value: protects=the owner's 2026-10-21 rule reaching the agent whole after every compaction (PRODUCT_GOAL.md in full and the PNG, then the Issue; AGENTS.md from disk only when it is not in context or changed, owner 2026-10-26); fails_when=the hook prints all of AGENTS.md (Claude Code then injects only a 2,000-character preview), the rule leaves the first 2,000 characters, or a restored section differs from AGENTS.md; no_claim=that the agent actually performs the reads
test('compaction restores the re-entry rule and the Mandatory entry and Standing directions sections within the inline limit', () => {
  // Arrange
  const settings = JSON.parse(
    readFileSync(new URL('./settings.json', import.meta.url), 'utf8'),
  )
  const compaction = settings.hooks.SessionStart.find(
    (entry) => entry.matcher === 'compact',
  )
  const agents = readFileSync(new URL('../AGENTS.md', import.meta.url), 'utf8')
  // Act
  const result = spawnSync('/bin/sh', ['-c', compaction.hooks[0].command], {
    cwd: new URL('../extension', import.meta.url),
    env: { ...process.env, CLAUDE_PROJECT_DIR: projectDirectory },
    input: compactEvent,
    encoding: 'utf8',
  })
  const output = JSON.parse(result.stdout)
  const context = output.hookSpecificOutput.additionalContext
  // Assert
  assert.equal(result.status, 0)
  assert.equal(result.stderr, '')
  assert.equal(output.hookSpecificOutput.hookEventName, 'SessionStart')
  assert.ok(context.includes(root))
  assert.ok(
    context.length <= 10_000,
    `context has ${context.length} characters`,
  )
  // Both bounds: a missing rule gives -1, which alone would pass `< 2_000` (F84).
  // The hook's own sentence, not the phrase that AGENTS.md's Mandatory entry section repeats further down.
  const rulePosition = context.indexOf(
    "The owner's most important rule: before any other work after this compaction, whatever the task, read PRODUCT_GOAL.md in full, every line, and open the approved PNG",
  )
  assert.ok(rulePosition >= 0, 'the re-entry rule is missing')
  assert.ok(rulePosition < 2_000, `the rule starts at ${rulePosition}`)
  // The PNG the rule names must be the committed file, not a path left behind by a move.
  const pngPath = context.match(/open the approved PNG \(([^)]+)\)/)?.[1]
  assert.equal(pngPath, 'assets/codebook-product-spec-v9.png')
  assert.ok(existsSync(join(root, pngPath)), `${pngPath} does not exist`)
  assert.ok(context.includes(agentsSection(agents, '## Mandatory entry')))
  assert.ok(context.includes(agentsSection(agents, '## Standing directions')))
  assert.match(
    context,
    /Preserve pending owner instructions and any explicit pause/,
  )
  assert.equal(output.continue, undefined)
  assert.equal(output.decision, undefined)
})

// Value: protects=the rule surviving a grown AGENTS.md; fails_when=sections longer than the inline limit are printed anyway (the preview would cut the context) or the hook fails instead of restoring the rule; no_claim=the wording of the restored sections
test('an AGENTS.md whose restored sections outgrow the limit still restores the rule and points to the file', () => {
  // Arrange
  const oversized = [
    '# codebook agent instructions',
    '',
    '## Mandatory entry',
    '',
    'Read the goal.\n'.repeat(400),
    '## Standing directions',
    '',
    'Keep the owner scope.\n'.repeat(400),
    '## Native QA',
    '',
    'Record windows.',
    '',
  ].join('\n')
  // Act
  const result = runHookBeside(oversized)
  const context = JSON.parse(result.stdout).hookSpecificOutput.additionalContext
  // Assert
  assert.equal(result.status, 0)
  assert.ok(
    context.length <= 10_000,
    `context has ${context.length} characters`,
  )
  assert.match(
    context,
    /read PRODUCT_GOAL\.md in full, every line, and open the approved PNG/,
  )
  assert.match(
    context,
    /Mandatory entry and Standing directions sections exceed this reminder's 10000-character limit; read them in AGENTS\.md on disk now\./,
  )
  assert.ok(!context.includes('Read the goal.\nRead the goal.'))
})

// Value: protects=the owner's re-entry rule reaching the agent when a restored section is renamed or removed (F74); fails_when=the hook fails or prints nothing instead of printing the rule and naming the missing section; no_claim=which sections AGENTS.md should have
test('an AGENTS.md without the Standing directions section still restores the rule, the section it has, and names the missing one', () => {
  // Arrange
  const withoutDirections =
    '# codebook agent instructions\n\n## Mandatory entry\n\nRead the goal.\n'
  // Act
  const result = runHookBeside(withoutDirections)
  const context = JSON.parse(result.stdout).hookSpecificOutput.additionalContext
  // Assert
  assert.equal(result.status, 0)
  assert.match(
    context,
    /read PRODUCT_GOAL\.md in full, every line, and open the approved PNG/,
  )
  assert.ok(context.includes('## Mandatory entry\n\nRead the goal.'))
  assert.match(
    context,
    /AGENTS\.md has no Standing directions section under that exact heading; read AGENTS\.md in full on disk now\./,
  )
  assert.match(
    result.stderr,
    /AGENTS\.md is missing its Standing directions section\./,
  )
})

// Value: protects=the restored sections on a Git for Windows checkout (CRLF) and with trailing spaces after a heading (F74); fails_when=a CRLF or padded heading is not found, so the sections are dropped; no_claim=the wording of the sections
test('an AGENTS.md with CRLF line ends and padded headings restores both sections whole', () => {
  // Arrange
  const crlf = [
    '# codebook agent instructions',
    '',
    '## Mandatory entry  ',
    '',
    'Read the goal.',
    '',
    '## Standing directions\t',
    '',
    'Keep the owner scope.',
    '',
    '## Native QA',
    '',
    'Record windows.',
    '',
  ].join('\r\n')
  // Act
  const result = runHookBeside(crlf)
  const context = JSON.parse(result.stdout).hookSpecificOutput.additionalContext
  // Assert
  assert.equal(result.status, 0)
  assert.equal(result.stderr, '')
  assert.ok(context.includes('## Mandatory entry\n\nRead the goal.'))
  assert.ok(context.includes('## Standing directions\n\nKeep the owner scope.'))
  assert.ok(!context.includes('Record windows.'))
  assert.ok(!context.includes('\r'))
})

// Value: protects=the owner's rule when every restored heading was renamed (F74); fails_when=the hook prints nothing or fails; no_claim=any section text
test('an AGENTS.md whose restored headings were all renamed still restores the rule and names both missing sections', () => {
  // Arrange
  const renamed = '# codebook agent instructions\n\n## Entry\n\nRead.\n'
  // Act
  const result = runHookBeside(renamed)
  const context = JSON.parse(result.stdout).hookSpecificOutput.additionalContext
  // Assert
  assert.equal(result.status, 0)
  assert.match(
    context,
    /read PRODUCT_GOAL\.md in full, every line, and open the approved PNG/,
  )
  assert.match(
    context,
    /AGENTS\.md has no Mandatory entry or Standing directions section under that exact heading/,
  )
})

test('startup, resume and other events do not add compaction instructions', () => {
  // Arrange
  const events = [
    { hook_event_name: 'SessionStart', source: 'startup' },
    { hook_event_name: 'SessionStart', source: 'resume' },
    { hook_event_name: 'PostCompact', source: 'compact' },
  ]
  for (const event of events) {
    // Act
    const result = spawnSync(process.execPath, [script], {
      input: JSON.stringify(event),
      encoding: 'utf8',
    })
    // Assert
    assert.equal(result.status, 0)
    assert.equal(result.stdout, '')
  }
})

test('malformed hook input reports failure without inventing restored context', () => {
  // Arrange / Act
  const result = spawnSync(process.execPath, [script], {
    input: '{',
    encoding: 'utf8',
  })
  // Assert
  assert.equal(result.status, 1)
  assert.equal(result.stdout, '')
  assert.match(result.stderr, /Codebook context restoration failed/)
})

test('Claude Code registers compaction restoration once, through a project-resolved command', () => {
  // Arrange / Act
  const settings = JSON.parse(
    readFileSync(new URL('./settings.json', import.meta.url), 'utf8'),
  )
  const compaction = settings.hooks.SessionStart.filter(
    (entry) => entry.matcher === 'compact',
  )
  // Assert
  assert.equal(compaction.length, 1)
  assert.equal(
    compaction[0].hooks[0].command,
    'node "$CLAUDE_PROJECT_DIR/.claude/restore-product-context.mjs"',
  )
  assert.equal(compaction[0].hooks[0].timeout, 5)
})

// Value: protects=the restored sections staying verbatim: a section line that ends in two spaces (a Markdown hard break) keeps them, while its heading still matches with trailing spaces (F268); fails_when=every line loses its trailing spaces, so the restored text differs from AGENTS.md; why_new=PR-1's /ship Claude adversarial review, cycle 3: the hook trimmed every line to match its headings; seam=none; no_claim=the wording of the sections
test('a restored section keeps the trailing spaces of its lines', () => {
  // Arrange
  const withHardBreak = [
    '# codebook agent instructions',
    '',
    '## Mandatory entry  ',
    '',
    'Read the goal,  ',
    'then the image.',
    '',
    '## Standing directions',
    '',
    'Keep the owner scope.',
    '',
  ].join('\n')

  // Act
  const result = runHookBeside(withHardBreak)
  const context = JSON.parse(result.stdout).hookSpecificOutput.additionalContext

  // Assert
  assert.equal(result.status, 0)
  assert.ok(
    context.includes('## Mandatory entry\n\nRead the goal,  \nthen the image.'),
  )
})

/** Runs the Antigravity PreInvocation command registered in .agents/hooks.json from .agents/, as Antigravity runs it. */
function runRegisteredAntigravityHook(payload) {
  const hooks = JSON.parse(
    readFileSync(new URL('../.agents/hooks.json', import.meta.url), 'utf8'),
  )
  const handler = hooks['restore-product-context'].PreInvocation[0]
  return spawnSync('/bin/sh', ['-c', handler.command], {
    cwd: new URL('../.agents', import.meta.url),
    input: JSON.stringify(payload),
    encoding: 'utf8',
  })
}

// Value: protects=Antigravity compaction restoration registered in .agents/hooks.json delivering the same owner rule and verbatim sections once per CHECKPOINT without repeating on later invocations; fails_when=hooks.json misconfigures the relative command or schema, PreInvocation fails to detect a new DONE CHECKPOINT, or it repeats the injection on every subsequent model call; no_claim=that Antigravity's runtime writes CHECKPOINT in every future release
test('Antigravity registers compaction restoration under PreInvocation and injects the restored context once per checkpoint', () => {
  // Arrange
  const hooks = JSON.parse(
    readFileSync(new URL('../.agents/hooks.json', import.meta.url), 'utf8'),
  )
  const handlers = hooks['restore-product-context'].PreInvocation
  const agents = readFileSync(new URL('../AGENTS.md', import.meta.url), 'utf8')
  const tempDir = mkdtempSync(join(tmpdir(), 'codebook-agy-restore-'))
  const transcriptPath = join(tempDir, 'transcript.jsonl')
  const artifactDirectoryPath = join(tempDir, 'brain')
  const payload = {
    hookEventName: 'PreInvocation',
    invocationNum: 0,
    initialNumSteps: 323,
    conversationId: 'conv-test-1',
    transcriptPath,
    artifactDirectoryPath,
    lastUserInput: 'Continue work',
  }
  try {
    writeFileSync(
      transcriptPath,
      [
        JSON.stringify({
          step_index: 321,
          type: 'GENERIC',
          status: 'DONE',
          content: 'ordinary step',
        }),
        JSON.stringify({
          step_index: 322,
          source: 'SYSTEM',
          type: 'CHECKPOINT',
          status: 'DONE',
          content: '# Resuming from a compaction\n\nSummary.',
        }),
        '',
      ].join('\n'),
    )

    // Act
    const first = runRegisteredAntigravityHook(payload)
    const second = runRegisteredAntigravityHook({
      ...payload,
      invocationNum: 1,
    })
    appendFileSync(
      transcriptPath,
      JSON.stringify({
        step_index: 323,
        type: 'PLANNER_RESPONSE',
        status: 'DONE',
      }) + '\n',
    )
    const afterOrdinaryStep = runRegisteredAntigravityHook({
      ...payload,
      invocationNum: 2,
    })
    appendFileSync(
      transcriptPath,
      JSON.stringify({
        step_index: 691,
        source: 'SYSTEM',
        type: 'CHECKPOINT',
        status: 'DONE',
        content: '# Resuming from a compaction\n\nSecond summary.',
      }) + '\n',
    )
    const secondCompaction = runRegisteredAntigravityHook({
      ...payload,
      invocationNum: 0,
      initialNumSteps: 692,
    })
    const afterSecondCompaction = runRegisteredAntigravityHook({
      ...payload,
      invocationNum: 1,
      initialNumSteps: 693,
    })

    // Assert
    assert.equal(handlers.length, 1)
    assert.equal(handlers[0].type, 'command')
    assert.equal(
      handlers[0].command,
      'node ../.claude/restore-product-context.mjs',
    )
    assert.equal(handlers[0].timeout, 5)

    assert.equal(first.status, 0)
    assert.equal(first.stderr, '')
    const firstOutput = JSON.parse(first.stdout)
    assert.deepEqual(Object.keys(firstOutput), ['injectSteps'])
    assert.equal(firstOutput.injectSteps.length, 1)
    const context = firstOutput.injectSteps[0].systemMessage.systemMessage
    assert.ok(context.includes(root))
    assert.ok(
      context.length <= 10_000,
      `context has ${context.length} characters`,
    )
    const rulePosition = context.indexOf(
      "The owner's most important rule: before any other work after this compaction, whatever the task, read PRODUCT_GOAL.md in full, every line, and open the approved PNG",
    )
    assert.ok(rulePosition >= 0, 'the re-entry rule is missing')
    assert.ok(rulePosition < 2_000, `the rule starts at ${rulePosition}`)
    assert.ok(context.includes(agentsSection(agents, '## Mandatory entry')))
    assert.ok(
      context.includes(agentsSection(agents, '## Standing directions')),
    )

    assert.equal(second.status, 0)
    assert.deepEqual(JSON.parse(second.stdout), {})
    assert.equal(afterOrdinaryStep.status, 0)
    assert.deepEqual(JSON.parse(afterOrdinaryStep.stdout), {})

    assert.equal(secondCompaction.status, 0)
    assert.equal(secondCompaction.stderr, '')
    assert.equal(
      JSON.parse(secondCompaction.stdout).injectSteps[0].systemMessage
        .systemMessage,
      context,
    )
    assert.equal(afterSecondCompaction.status, 0)
    assert.deepEqual(JSON.parse(afterSecondCompaction.stdout), {})
  } finally {
    rmSync(tempDir, { recursive: true, force: true })
  }
})

// Value: protects=ordinary Antigravity turns from false-positive reminders (missing transcript, non-DONE checkpoints, or tool output mentioning "CHECKPOINT"), while still detecting a valid checkpoint at step_index 0; fails_when=a missing transcript throws, a substring match triggers on non-checkpoint steps, or step_index 0 is rejected as falsy; no_claim=other Antigravity hook events
test('Antigravity PreInvocation stays silent for missing transcripts, non-DONE checkpoints, and non-checkpoint text, then fires for step_index 0', () => {
  // Arrange
  const tempDir = mkdtempSync(join(tmpdir(), 'codebook-agy-silent-'))
  const transcriptPath = join(tempDir, 'transcript.jsonl')
  const artifactDirectoryPath = join(tempDir, 'brain')
  const payload = {
    hookEventName: 'PreInvocation',
    transcriptPath,
    artifactDirectoryPath,
  }
  try {
    // Act
    const beforeFileExists = runRegisteredAntigravityHook(payload)
    const scratchExistsAfterMissing = existsSync(
      join(artifactDirectoryPath, 'scratch'),
    )
    writeFileSync(
      transcriptPath,
      [
        JSON.stringify({
          step_index: 0,
          type: 'GENERIC',
          status: 'DONE',
          content: 'log line mentioning "CHECKPOINT" inside output',
        }),
        JSON.stringify({
          step_index: 1,
          type: 'CHECKPOINT',
          status: 'RUNNING',
          content: '# Resuming from a compaction',
        }),
        '',
      ].join('\n'),
    )
    const beforeDoneCheckpoint = runRegisteredAntigravityHook(payload)
    appendFileSync(
      transcriptPath,
      JSON.stringify({
        step_index: 0,
        type: 'CHECKPOINT',
        status: 'DONE',
        content: '# Resuming from a compaction',
      }) + '\n',
    )
    const atStepZero = runRegisteredAntigravityHook(payload)

    // Assert
    assert.equal(beforeFileExists.status, 0)
    assert.deepEqual(JSON.parse(beforeFileExists.stdout), {})
    assert.equal(scratchExistsAfterMissing, false)

    assert.equal(beforeDoneCheckpoint.status, 0)
    assert.deepEqual(JSON.parse(beforeDoneCheckpoint.stdout), {})

    assert.equal(atStepZero.status, 0)
    assert.match(
      JSON.parse(atStepZero.stdout).injectSteps[0].systemMessage.systemMessage,
      /CODEBOOK: RESTORE PRODUCT CONTEXT AFTER COMPACTION/,
    )
  } finally {
    rmSync(tempDir, { recursive: true, force: true })
  }
})

// Value: protects=incremental scanning across partial writes (no trailing newline yet), UTF-8 multi-byte characters, oversized non-checkpoint lines (>1 MiB), and transcript truncation/replacement; fails_when=a partial line advances past itself and misses the completed checkpoint, an oversized line crashes or corrupts line boundaries, or a replaced smaller transcript keeps a stale high checkpoint watermark; no_claim=concurrent writers to the same state file
test('Antigravity PreInvocation handles partial lines, multi-byte UTF-8, oversized lines, and transcript replacement', () => {
  // Arrange
  const tempDir = mkdtempSync(join(tmpdir(), 'codebook-agy-edge-'))
  const transcriptPath = join(tempDir, 'transcript.jsonl')
  const artifactDirectoryPath = join(tempDir, 'brain')
  const payload = {
    hookEventName: 'PreInvocation',
    transcriptPath,
    artifactDirectoryPath,
  }
  try {
    const partialCheckpoint = JSON.stringify({
      step_index: 50,
      type: 'CHECKPOINT',
      status: 'DONE',
      content: '日本語の要約',
    })
    const splitPoint = Math.floor(partialCheckpoint.length / 2)
    writeFileSync(
      transcriptPath,
      JSON.stringify({ step_index: 49, type: 'GENERIC', content: '日本語テキスト' }) +
        '\n' +
        partialCheckpoint.slice(0, splitPoint),
    )

    // Act
    const duringPartialWrite = runRegisteredAntigravityHook(payload)
    appendFileSync(transcriptPath, partialCheckpoint.slice(splitPoint) + '\n')
    const afterLineCompletes = runRegisteredAntigravityHook(payload)

    // Append a >1 MiB non-checkpoint line followed by a new checkpoint.
    appendFileSync(
      transcriptPath,
      JSON.stringify({
        step_index: 51,
        type: 'GENERIC',
        content: 'x'.repeat(1_200_000),
      }) +
        '\n' +
        JSON.stringify({
          step_index: 52,
          type: 'CHECKPOINT',
          status: 'DONE',
        }) +
        '\n',
    )
    const afterOversizedLine = runRegisteredAntigravityHook(payload)

    // Replace the transcript with a smaller file whose checkpoint step_index is lower than 52.
    writeFileSync(
      transcriptPath,
      JSON.stringify({
        step_index: 12,
        type: 'CHECKPOINT',
        status: 'DONE',
      }) + '\n',
    )
    const afterReplacement = runRegisteredAntigravityHook(payload)

    // Assert
    assert.equal(duringPartialWrite.status, 0)
    assert.deepEqual(JSON.parse(duringPartialWrite.stdout), {})

    assert.equal(afterLineCompletes.status, 0)
    assert.match(
      JSON.parse(afterLineCompletes.stdout).injectSteps[0].systemMessage
        .systemMessage,
      /CODEBOOK: RESTORE PRODUCT CONTEXT AFTER COMPACTION/,
    )

    assert.equal(afterOversizedLine.status, 0)
    assert.match(
      JSON.parse(afterOversizedLine.stdout).injectSteps[0].systemMessage
        .systemMessage,
      /CODEBOOK: RESTORE PRODUCT CONTEXT AFTER COMPACTION/,
    )

    assert.equal(afterReplacement.status, 0)
    assert.match(
      JSON.parse(afterReplacement.stdout).injectSteps[0].systemMessage
        .systemMessage,
      /CODEBOOK: RESTORE PRODUCT CONTEXT AFTER COMPACTION/,
    )
  } finally {
    rmSync(tempDir, { recursive: true, force: true })
  }
})

// Value: protects=recovery from a corrupt scratch state file and rejection of invalid or relative hook paths without touching disk; fails_when=corrupt JSON in scratch breaks PreInvocation or relative paths are accepted; no_claim=filesystem permissions beyond what the OS enforces
test('Antigravity PreInvocation recovers from corrupt state and returns {} for invalid or relative paths', () => {
  // Arrange
  const tempDir = mkdtempSync(join(tmpdir(), 'codebook-agy-recover-'))
  const transcriptPath = join(tempDir, 'transcript.jsonl')
  const artifactDirectoryPath = join(tempDir, 'brain')
  const scratchDir = join(artifactDirectoryPath, 'scratch')
  mkdirSync(scratchDir, { recursive: true })
  writeFileSync(
    join(scratchDir, 'restore-product-context-state.json'),
    '{not-valid-json',
  )
  writeFileSync(
    transcriptPath,
    JSON.stringify({ step_index: 7, type: 'CHECKPOINT', status: 'DONE' }) +
      '\n',
  )
  try {
    // Act
    const relativePathResult = runRegisteredAntigravityHook({
      hookEventName: 'PreInvocation',
      transcriptPath: 'relative/transcript.jsonl',
      artifactDirectoryPath,
    })
    const missingArtifactResult = runRegisteredAntigravityHook({
      hookEventName: 'PreInvocation',
      transcriptPath,
    })
    const recovered = runRegisteredAntigravityHook({
      hookEventName: 'PreInvocation',
      transcriptPath,
      artifactDirectoryPath,
    })
    const persistedState = JSON.parse(
      readFileSync(
        join(scratchDir, 'restore-product-context-state.json'),
        'utf8',
      ),
    )

    // Assert
    assert.equal(relativePathResult.status, 0)
    assert.deepEqual(JSON.parse(relativePathResult.stdout), {})
    assert.equal(missingArtifactResult.status, 0)
    assert.deepEqual(JSON.parse(missingArtifactResult.stdout), {})

    assert.equal(recovered.status, 0)
    assert.match(
      JSON.parse(recovered.stdout).injectSteps[0].systemMessage.systemMessage,
      /CODEBOOK: RESTORE PRODUCT CONTEXT AFTER COMPACTION/,
    )
    assert.equal(persistedState.lastCheckpointStepIndex, 7)
  } finally {
    rmSync(tempDir, { recursive: true, force: true })
  }
})

// Value: protects=compaction delivery surviving a transient AGENTS.md read error: the hook exits nonzero without advancing the checkpoint cursor so the next PreInvocation delivers the reminder; fails_when=the cursor advances before AGENTS.md is read, permanently dropping the compaction reminder; no_claim=other I/O failures
test('Antigravity PreInvocation does not advance checkpoint state when AGENTS.md cannot be read', () => {
  // Arrange
  const tempDir = mkdtempSync(join(tmpdir(), 'codebook-agy-retry-'))
  const transcriptPath = join(tempDir, 'transcript.jsonl')
  const artifactDirectoryPath = join(tempDir, 'brain')
  const statePath = join(
    artifactDirectoryPath,
    'scratch',
    'restore-product-context-state.json',
  )
  const payload = JSON.stringify({
    hookEventName: 'PreInvocation',
    transcriptPath,
    artifactDirectoryPath,
  })
  try {
    mkdirSync(join(tempDir, '.claude'))
    copyFileSync(
      script,
      join(tempDir, '.claude', 'restore-product-context.mjs'),
    )
    writeFileSync(
      transcriptPath,
      JSON.stringify({ step_index: 15, type: 'CHECKPOINT', status: 'DONE' }) +
        '\n',
    )

    // Act
    const failed = spawnSync(
      process.execPath,
      [join(tempDir, '.claude', 'restore-product-context.mjs')],
      { input: payload, encoding: 'utf8' },
    )
    const stateExistsAfterFailure = existsSync(statePath)
    writeFileSync(
      join(tempDir, 'AGENTS.md'),
      '# codebook\n\n## Mandatory entry\n\nRead.\n\n## Standing directions\n\nKeep.\n',
    )
    const retried = spawnSync(
      process.execPath,
      [join(tempDir, '.claude', 'restore-product-context.mjs')],
      { input: payload, encoding: 'utf8' },
    )

    // Assert
    assert.equal(failed.status, 1)
    assert.equal(failed.stdout, '')
    assert.match(failed.stderr, /Codebook context restoration failed/)
    assert.equal(stateExistsAfterFailure, false)

    assert.equal(retried.status, 0)
    assert.match(
      JSON.parse(retried.stdout).injectSteps[0].systemMessage.systemMessage,
      /## Mandatory entry\n\nRead\./,
    )
  } finally {
    rmSync(tempDir, { recursive: true, force: true })
  }
})

// Value: protects=.agents/hooks.json staying tracked despite user-global ignore rules on .agents while keeping other local .agents files ignored; fails_when=.gitignore omits the .agents whitelist or shares private .agents/skills files; no_claim=developer-local .gitignore_global rules
test('repository .gitignore shares .agents/hooks.json while ignoring other files under .agents', () => {
  // Arrange / Act: --no-index evaluates ignore rules even after .agents/hooks.json is tracked in Git.
  const hooksQuiet = spawnSync(
    'git',
    ['check-ignore', '--no-index', '--quiet', '.agents/hooks.json'],
    { cwd: root, encoding: 'utf8' },
  )
  const hooksVerbose = spawnSync(
    'git',
    ['check-ignore', '--no-index', '-v', '.agents/hooks.json'],
    { cwd: root, encoding: 'utf8' },
  )
  const [hooksSource, , hooksRule] = hooksVerbose.stdout
    .split('\t')[0]
    .split(':')
  const localSkillDecision = spawnSync(
    'git',
    ['check-ignore', '--no-index', '-v', '.agents/skills/local/SKILL.md'],
    { cwd: root, encoding: 'utf8' },
  )
  const [skillSource, , skillRule] = localSkillDecision.stdout
    .split('\t')[0]
    .split(':')

  // Assert
  // Without -v (with --quiet), a negated path exits 1 (not ignored); with -v, Git prints the matching negation rule.
  assert.equal(hooksQuiet.status, 1)
  assert.equal(hooksVerbose.status, 0)
  assert.deepEqual(
    { source: hooksSource, rule: hooksRule },
    { source: '.gitignore', rule: '!/.agents/hooks.json' },
  )
  assert.equal(localSkillDecision.status, 0)
  assert.deepEqual(
    { source: skillSource, rule: skillRule },
    { source: '.gitignore', rule: '/.agents/*' },
  )
})
