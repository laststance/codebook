import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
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
