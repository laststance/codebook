import assert from 'node:assert/strict'
import { test } from 'node:test'

import { readFigureSource, type FigureProject } from '../wikiFigureSource'

/** Reads the files of an invented project as a figure does. */
function projectOf(files: Record<string, string[]>): FigureProject {
  const read = new Map(
    Object.entries(files).map(([path, lines]) => [
      path,
      readFigureSource(lines, path),
    ]),
  )
  return {
    sourceOf: (path) => read.get(path),
    indexed: {
      paths: new Map(Object.keys(files).map((path) => [path, path])),
      packages: new Map(),
    },
  }
}

// Value: protects=the reader of a Component Tree in a Next.js app, where a page imports a component under another name than its file declares; fails_when=the other name is not known, or a component of the same file that is not the default takes it; why_new=Cycle 0211 (seen in nextjs-dashboard); seam=invented files
test('a source finds what another file declares under the name it imports it by', () => {
  // Arrange
  const project = projectOf({
    'app/page.tsx': [
      "import { Suspense } from 'react'",
      "import Table, { Row as Line } from './table'",
      'export default function Page() {',
      '  return <Suspense><Table /><Line /></Suspense>',
      '}',
    ],
    'app/table.tsx': [
      'export function Row() {}',
      'export default async function InvoicesTable() {}',
    ],
  })
  const page = project.sourceOf('app/page.tsx')!
  const table = project.sourceOf('app/table.tsx')!
  const usedAs = (name: string, line?: number): string[] => {
    const use = page.useIn(
      page.partAt(3, 'Page')!,
      { name, part: line === undefined ? undefined : table.partAt(line, name) },
      { project, order: ['drawn'] },
    )
    return [use?.writtenAs, use?.module].filter((word) => word !== undefined)
  }

  // Act / Assert
  assert.deepEqual(usedAs('InvoicesTable', 2), ['Table'])
  assert.deepEqual(usedAs('Row', 1), ['Line'])
  assert.deepEqual(usedAs('Suspense'), ['Suspense', 'react'])
  assert.deepEqual(usedAs('Missing'), [])
})

// Value: protects=the mark that says a component runs in the browser; fails_when=the directive is missed behind a comment, or found in the middle of a file; why_new=Cycle 0211; seam=none
test('only a directive at the top says that a file runs in the browser', () => {
  // Act / Assert
  assert.equal(
    readFigureSource(
      ['/* © */ // note', '', "'use client'"],
      'a.tsx',
    ).isClient(),
    true,
  )
  assert.equal(
    readFigureSource(["import a from 'a'", "'use client'"], 'a.tsx').isClient(),
    false,
  )
  assert.equal(
    readFigureSource(['/* a */ '.repeat(5_000)], 'a.tsx').isClient(),
    false,
  )
})

// Value: protects=the publisher's time on a project of a thousand files, of which a figure of imports reads only the imports; fails_when=the search for secrets runs before a line or a check of words needs it, or answers otherwise at the second call; why_new=Cycle 0211; seam=none
test('a source is searched for secrets when its lines are shown, and answers the same each time', () => {
  // Arrange
  const source = readFigureSource(["const token = 'low-entropy'"], 'src/a.ts')

  // Act
  const first = source.shown

  // Assert
  assert.deepEqual(first, ['const token = [masked]'])
  assert.equal(source.shown, first)
  assert.equal(source.hiddenLineOf('It is low-entropy.'), 1)
  assert.equal(source.repeatsHidden('It is fine.'), false)
})

// Value: protects=the learner whose page cites a file that a tool wrote, with one very long sum or chain in it; fails_when=one of the readings of a script overflows the stack and the publisher ends with its error, or one says something of such a file while another cannot read it; why_new=outside review of the joined tree: the levels and the expressions of a sum of 6,000 names threw; seam=none
test('a script that is nested too deep is one nobody can read, for every reading alike, and a deep one that people write is read', () => {
  // Arrange
  const sumOf = (count: number) =>
    readFigureSource(
      ['const first = 1', `const all = ${Array(count).fill('a').join(' + ')}`],
      'src/a.ts',
    )

  // Act
  const deep = sumOf(6_000)
  const usual = sumOf(500)

  // Assert
  assert.equal(deep.isUnread(), true)
  assert.equal(deep.syntax(), undefined)
  assert.equal(deep.levels().isRead, false)
  assert.equal(deep.expressions(), undefined)
  assert.equal(deep.types().isRead, false)
  assert.deepEqual(deep.order().between({ line: 1 }, { line: 2 }), {
    kind: 'open',
  })
  assert.equal(usual.isUnread(), false)
  assert.equal(usual.levels().isRead, true)
  assert.deepEqual(usual.expressions(), [])
  assert.equal(usual.types().isRead, true)
  assert.deepEqual(usual.order().between({ line: 1 }, { line: 2 }), {
    kind: 'free',
  })
})
