import assert from 'node:assert/strict'
import { test } from 'node:test'

import { lineStartsOf } from '../utils/maskedSource'
import { sourceDecisionsOf } from '../utils/sourceDecisionsOf'
import { sourceTokensOf } from '../utils/sourceTokens'
import { textRegionsOf } from '../utils/textRegionsOf'

/** Each place a source decides at, as `first–last line kind`, with `+` behind a condition of several parts. */
const decisionsOf = (lines: string[], path: string): string[] => {
  const text = lines.join('\n')
  return sourceDecisionsOf(
    {
      text,
      tokens: sourceTokensOf(text, textRegionsOf(text, path)),
      lineStarts: lineStartsOf(text),
    },
    path,
  ).map(
    ({ line, endLine, kind, hasParts }) =>
      `${line}–${endLine} ${kind}${hasParts ? '+' : ''}`,
  )
}

// Value: protects=the second look asks a chat about the places where a function really decides: a condition with its last line, the parts it has, a switch as one place, a choice in an expression and a failure somebody catches; fails_when=one of them is missed, a condition over three lines ends on its first, or a word in a text, a comment, a member or a type counts; why_new=Cycle 0214; seam=none; no_claim=what the condition means
test('the places a TypeScript source decides at are told by its tokens', () => {
  // Act
  const decisions = decisionsOf(
    [
      'type Shown<T> = T extends string ? T : never',
      'interface Row { note?: string; if: number }',
      'export async function load(key: string, row: Row) {',
      '  // if (key) nothing happens',
      "  const text = 'if (key) return'",
      '  if (!key) return row.if',
      '  if (',
      "    typeof key !== 'string' ||",
      '    key.length > 9',
      '  ) {',
      "    throw new Error('while (true)')",
      '  } else if (row.note) {',
      '    return row.note',
      '  }',
      '  switch (key) {',
      "    case 'a':",
      "    case 'b':",
      '      return 1',
      '  }',
      '  try {',
      '    return await read(key).catch(() => undefined)',
      '  } catch (error) {',
      '    report(error)',
      '  }',
      '  while (row.if > 0) row.if--',
      '  return row.note ? text : `none`',
      '}',
    ],
    'src/load.ts',
  )

  // Assert
  assert.deepEqual(decisions, [
    '6–6 condition',
    '7–10 condition+',
    '12–12 condition',
    '15–19 choice',
    '21–21 failure',
    '22–22 failure',
    '25–25 condition',
    '26–26 either',
  ])
})

// Value: protects=repositories in the other languages of a Wiki get the same questions; fails_when=a language without brackets around its conditions gives none, or loses the parts written as words; why_new=Cycle 0214; seam=none; no_claim=every form of these languages
test('conditions, choices and failures are found in Swift, Rust, Python and Bash too', () => {
  // Act
  const decisions = {
    swift: decisionsOf(
      [
        'func show(_ row: Row?) throws -> Int {',
        '  guard let row, row.isReady else { return 0 }',
        '  if row.count > 3 && !row.isOld {',
        '    return 1',
        '  }',
        '  do { try draw(row) } catch { report(error) }',
        '}',
      ],
      'App/Show.swift',
    ),
    rust: decisionsOf(
      [
        'fn show(row: Option<Row>) -> u8 {',
        '    let row = row.ok_or("none")?;',
        '    match row.kind {',
        '        Kind::A => 1,',
        '        _ => 2,',
        '    }',
        '}',
      ],
      'src/show.rs',
    ),
    python: decisionsOf(
      [
        'def show(row):',
        '    if row.ready and not row.old:',
        '        return 1',
        '    try:',
        '        draw(row)',
        '    except ValueError as error:',
        '        report(error)',
      ],
      'app/show.py',
    ),
    bash: decisionsOf(
      [
        'show() {',
        '  if [ -z "$1" ]; then',
        '    return 1',
        '  fi',
        '  case "$1" in',
        '    a) echo first ;;',
        '  esac',
        '}',
      ],
      'scripts/show.sh',
    ),
  }

  // Assert
  assert.deepEqual(decisions, {
    swift: ['2–2 condition', '3–3 condition+', '6–6 failure'],
    rust: ['3–6 choice'],
    python: ['2–2 condition+', '6–6 failure'],
    bash: ['2–2 condition', '5–5 choice'],
  })
})
