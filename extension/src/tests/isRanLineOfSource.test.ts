import assert from 'node:assert/strict'
import { test } from 'node:test'

import { isRanLineOfSource } from '../utils/isRanLineOfSource'

/** Judges one executed line against the source lines its map names, from the first line on. @example fits('work()', 'work()') // => true */
function fits(
  ran: string,
  source: string,
  mappings = 'AAAA',
  names: readonly string[] = [],
): boolean {
  return isRanLineOfSource({
    scriptSource: ran,
    map: { mappings, names },
    sourceIndex: 0,
    sourceText: source,
    line: 0,
  })
}

// Protects from: a stop in ordinary TypeScript being refused, because the transform takes types out, writes numbers its own way and renames what is imported.
test('a line fits when only types, line breaks and the way Vite writes numbers and imports differ', () => {
  // Arrange / Act
  const answers = [
    fits(
      'const note = {',
      'const note: Note = { id: notes.length + 1, title }',
    ),
    fits('await wait(1e3)', 'await wait(1_000)'),
    fits('if (Math.random() > .7) {', 'if (Math.random() > 0.7) {'),
    fits('const id = 0x182ba0bd1d7', 'const id = 1660978713047'),
    fits(
      'console.log((0,__vite_ssr_import_0__.noteLine)(note.title))',
      'console.log(line(note.title))',
    ),
    fits(
      'use({ noteLine: __vite_ssr_import_0__.noteLine })',
      'use({ noteLine })',
    ),
    fits('__vite_ssr_import_1__.default.saveNote(id)', 'db.saveNote(id)'),
    fits(
      'const db = await __vite_ssr_dynamic_import__("/src/db.ts")',
      "const db = await import('./db')",
    ),
    // One executed line for a call the source writes on three.
    fits('save(id, title)', 'save(\n  id,\n  title,\n)', 'AAAA,IACE,GACA'),
  ]
  // Assert
  assert.deepEqual(
    answers,
    Array.from({ length: 9 }, () => true),
  )
})

// Protects from: `redirect('/')` or `revalidate()` alone on a line being refused, because nothing but Vite's own words is left of it.
test('a line that only calls what the module imports fits by the name of the import at its mapped place', () => {
  // Arrange
  const ran = '(0,__vite_ssr_import_0__.revalidate)();'
  // Act
  const answers = [
    fits(ran, 'revalidate()'),
    fits(ran, 'resetAll()'),
    // The name stands in the line, and the map leads to another place of it.
    fits(ran, 'later(revalidate)'),
  ]
  // Assert
  assert.deepEqual(answers, [true, false, false])
})

// Protects from: a wrong map passing because a word is taken for the source's name on the word of the map alone.
test('a renamed variable fits only as the numbered name that the map and the source both hold at its place', () => {
  // Arrange: the map names column 4 of the line, `use(`, after column 4 of the source.
  const mappings = 'AAAA,IAAIA'
  // Act
  const answers = [
    fits('use(note2)', 'use(note)', mappings, ['note']),
    fits('use(total)', 'use(note)', mappings, ['note']),
    fits('use(note2)', 'use(todo)', mappings, ['note']),
    fits('use(note2)', 'use(note)', mappings, []),
  ]
  // Assert
  assert.deepEqual(answers, [true, false, false, false])
})

// Protects from: a line shown as another one of alike code, or a line nothing can prove.
test('a line does not fit with another word, another number, another order, no word or no position', () => {
  // Arrange / Act
  const answers = [
    fits('notes.push(note)', 'console.log(noteLine(note.title))'),
    fits('count += 1', 'count += 4'),
    fits('move(from, to)', 'move(to, from)'),
    fits('};', '}'),
    fits('work()', 'work()', ';AAAA'),
  ]
  // Assert
  assert.deepEqual(answers, [false, false, false, false, false])
})
