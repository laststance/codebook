import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'

import { z } from 'zod'

import { WIKI_FIGURE_SCRIPT_HASHES } from '../constants'

import {
  outcomeOf,
  placesOf,
  slotsOf,
  withValueAt,
} from './utils/explainerOutcomeOf'
import type { ExplainerRecord } from './utils/explainerRecords'
import { EXPLAINER_SAMPLES } from './utils/explainerSamples'
import {
  loadExplainerFamilies,
  newestExplainerVersion,
} from './utils/loadExplainerFamily'
import { readBundledSkillFile } from './utils/readBundledSkillFile'

/** The extension's folder; tests run from `dist/tests`. */
const EXTENSION_ROOT = join(__dirname, '..', '..')
/** The JSON examples of one section of a reference file, as a chat reads them. */
const examplesIn = (section: string): ExplainerRecord[] =>
  [...section.matchAll(/```json\n(.*?)\n```/gs)].map(([, example]) =>
    z.looseObject({ id: z.string() }).parse(JSON.parse(example ?? '')),
  )

/** Every cited piece of a value with its place, however deep it stands. */
const citationsIn = (
  value: unknown,
): { path: string; line: number; has: string }[] => {
  if (typeof value !== 'object' || value === null) return []
  const cited = z
    .object({ path: z.string(), line: z.number(), has: z.string() })
    .safeParse(value)
  return [
    ...(cited.success ? [cited.data] : []),
    ...Object.values(value).flatMap(citationsIn),
  ]
}

/** Files that hold nothing but the cited pieces of a record, each on its line. */
function sourcesCitedBy(record: ExplainerRecord): Record<string, string[]> {
  const sources: Record<string, string[]> = {}
  // A piece of code is named without a piece of its line.
  const paths = JSON.stringify(record).match(/"path":"([^"]+)"/g) ?? []
  for (const path of paths)
    sources[path.slice(8, -1)] ??= Array.from({ length: 60 }, () => '')
  const [codePath] = Object.keys(sources)
  const lineOnly = z.object({ line: z.number(), has: z.string() })
  const inOneFile = Object.values(record)
    .flat()
    .flatMap((item) => {
      const cited = lineOnly.safeParse(item)
      return cited.success && codePath
        ? [{ path: codePath, ...cited.data }]
        : []
    })
  for (const { path, line, has } of [
    ...citationsIn(record),
    ...(Object.keys(sources).length === 1 ? inOneFile : []),
  ]) {
    const lines = sources[path]!
    if (!lines[line - 1]?.includes(has))
      lines[line - 1] = `${lines[line - 1]} ${has}`.trim()
  }
  return sources
}

// Value: protects=the question guide, the setup and the package check, which know the figures of a Wiki from this file alone; fails_when=a kind, a field or a file of a family changed and the file was not written again; why_new=Cycle 0211; seam=none
test('src/explainerFamilies.ts is what its script writes from the publisher’s list of families', async () => {
  // Arrange
  const { explainerFamiliesText } = (await import(
    pathToFileURL(
      join(EXTENSION_ROOT, 'scripts', 'write-explainer-families.mjs'),
    ).href
  )) as { explainerFamiliesText: () => string }

  // Act
  const written = await readFile(
    join(EXTENSION_ROOT, 'src', 'explainerFamilies.ts'),
    'utf8',
  )

  // Assert
  assert.ok(
    written === explainerFamiliesText(),
    'run: node extension/scripts/write-explainer-families.mjs',
  )
})

// Value: protects=the learner who operates a figure, and the one on whose reader's origin its script runs; fails_when=the script of a family is not on the reader's list, or it or the family's style could turn text into markup or code, ask the network, keep something, or move a figure; why_new=Cycle 0211 (Cycles 0198 and 0208 checked their own); seam=the text of the script and the style; surviving=what a script does in a page (Reader DOM check)
test('the script of every family is one the reader lets run, and no script or style of a family builds from text, asks the network, stores or moves anything', async () => {
  // Arrange
  const families = await loadExplainerFamilies()

  // Act / Assert
  for (const { module, script, styles } of families) {
    const text = script()
    const hash = createHash('sha256').update(text).digest('base64')
    assert.ok(
      WIKI_FIGURE_SCRIPT_HASHES.includes(hash),
      `${module}: add '${hash}' to WIKI_FIGURE_SCRIPT_HASHES and to SERVED_SCRIPT_HASHES of deepWikiReader.test.ts; keep the hashes of released scripts`,
    )
    assert.doesNotMatch(
      text,
      /innerHTML|outerHTML|insertAdjacent|document\.write|\beval\b|\bFunction\(|\bimport\b|\bfetch\b|XMLHttpRequest|localStorage|sessionStorage|setTimeout|requestAnimationFrame|\bscroll(?!ytelling)|<\/script|<!--/,
      module,
    )
    assert.doesNotMatch(styles, /transition|animation|url\(|@import|</, module)
  }
})

/** The rules of a style, each selector for itself: a list and an `:is(…)` are written out, and what `:not(…)` leaves out is dropped, because it chooses nothing. */
const selectorsOf = (styles: string): string[] =>
  [...styles.matchAll(/([^{}]+)\{/g)]
    .map(([, head]) => head!.trim().replace(/:not\([^()]*\)/g, ''))
    .filter((head) => !head.startsWith('@'))
    .flatMap(writtenOut)
/** Writes a list of selectors out, one for each choice of `:is(…)`. @example writtenOut(':is(.a,.b) i') // => ['.a i', '.b i'] */
const writtenOut = (list: string): string[] => {
  const parts = list.split(/,(?![^()]*\))/)
  return parts.flatMap((part) => {
    const [whole, choices] = /:is\(([^()]*)\)/.exec(part) ?? []
    return whole === undefined
      ? [part.trim()]
      : choices!
          .split(',')
          .flatMap((choice) => writtenOut(part.replace(whole, choice.trim())))
  })
}
/** What every figure stands in or gets, so it tells no family from another one. */
const COMMON_MARKS = ['wiki-article', 'codebook-explainer', 'data-live']
/** What a selector asks for that can belong to one family: its classes, its data attributes, and other attributes with their value, each as a pattern of the text that draws it. */
const marksOf = (selector: string): RegExp[] =>
  [...selector.matchAll(/\.([\w-]+)|\[([\w-]+)(?:=([\w-]+))?/g)]
    .filter(
      ([, name, attribute]) => !COMMON_MARKS.includes((name ?? attribute)!),
    )
    .map(([, name, attribute, value]) =>
      name !== undefined || attribute!.startsWith('data-')
        ? new RegExp(`(?<![\\w-])${name ?? attribute}(?![\\w-])`)
        : new RegExp(`${attribute}['"]?\\s*[:,]\\s*['"]${value}['"]`),
    )

// Value: protects=the reader of a page with figures of several families, which must look as each does alone; fails_when=a rule of one family names only classes that another family draws too, so its colour or weight reaches the other one's figure; why_new=review of Cycle 0211: a pressed answer of a Quiz turned blue and bold beside a Component Tree; seam=the text of the modules; surviving=the colours themselves
test('a rule of one family asks for something that no figure of another family carries', async () => {
  // Arrange: the text of each module without its own style.
  const families = await loadExplainerFamilies()
  const texts = new Map<string, string>()
  for (const { module } of families)
    texts.set(
      module,
      (
        await readFile(
          join(EXTENSION_ROOT, 'skills', 'codebook', module),
          'utf8',
        )
      ).replace(/^const \w+_STYLES = `[\s\S]*?^`\.trim\(\);$/m, ''),
    )
  const isCarriedElsewhere = (module: string, mark: RegExp): boolean =>
    [...texts].some(([other, text]) => other !== module && mark.test(text))

  // Act: the first family holds what all figures share.
  const reaching = families.slice(1).flatMap(({ module, styles }) =>
    selectorsOf(styles)
      .filter((selector) =>
        marksOf(selector).every((mark) => isCarriedElsewhere(module, mark)),
      )
      .map((selector) => `${module}: ${selector}`),
  )

  // Assert
  assert.deepEqual(reaching, [])
})

// Value: protects=the chat that chooses a figure at the plan of a Wiki and writes its first one after the example; fails_when=a kind has no row in the table of questions, no section with fields and an example in its family's reference, or an example that Codebook refuses; why_new=Cycle 0211 (Cycle 0208 checked its own family); seam=an invented file for each path, with the cited pieces on their lines
test('every kind of figure has its question in the table, its section in the reference of its family, and an example there that Codebook draws', async () => {
  // Arrange
  const table = await readBundledSkillFile('references/explainer-patterns.md')
  const version = await newestExplainerVersion()

  // Act
  const missing: string[] = []
  for (const { module, reference, kinds } of await loadExplainerFamilies()) {
    const text = await readBundledSkillFile(
      `references/${reference.replace(/\.md$/, '')}.md`,
    )
    for (const kind of kinds.keys()) {
      // A family may have a table of its own behind one row of the first.
      const isAsked = `${table}\n${text}`
        .split('\n')
        .some((line) => line.startsWith('|') && line.includes(`\`${kind}\``))
      const section = text.split(`\n## ${kind}\n`)[1]?.split('\n## ')[0] ?? ''
      const [example] = examplesIn(section)
      const outcome = example
        ? await outcomeOf([example], {
            version,
            sources:
              EXPLAINER_SAMPLES[module]?.exampleSources ??
              sourcesCitedBy(example),
            earlier: EXPLAINER_SAMPLES[module]?.earlier,
          })
        : 'no example'
      if (!isAsked) missing.push(`${kind}: no row in a table of questions`)
      if (!outcome.includes(`data-explainer="${kind}"`))
        missing.push(`${kind}: ${outcome}`)
    }
  }

  // Assert
  assert.deepEqual(missing, [])
})

// Value: protects=the chat that puts a figure of recorded values into a Wiki page: it learns that the figure belongs into a saved replay, not that Codebook does not know it; fails_when=a kind of the reference for recorded figures is told to be no kind of Codebook; why_new=review of 0.2.198: five kinds were added to the replay and not to this sentence; seam=none
test('every kind that is drawn from a recording is refused in a Wiki page with the sentence that it stands in a saved replay', async () => {
  // Arrange: the kinds have a section each in their reference, beside sections with ordinary titles.
  const reference = await readBundledSkillFile(
    'references/explainer-recorded.md',
  )
  const kinds = [...reference.matchAll(/^## ([a-z]+(?:-[a-z]+)*)$/gm)].map(
    ([, kind]) => kind!,
  )

  // Act
  const refusals = []
  for (const kind of kinds)
    refusals.push(
      await outcomeOf([{ id: 'values', kind, title: 'Values', point: 'Two.' }]),
    )

  // Assert
  assert.equal(kinds.length, 7)
  assert.deepEqual(
    refusals.map((refusal) => /kind: “[a-z-]+” is [^;]*;/.exec(refusal)?.[0]),
    kinds.map(
      (kind) =>
        `kind: “${kind}” is drawn from a recording and stands only in a saved replay;`,
    ),
  )
})

// Value: protects=the reader of a page whose record was written to become markup or script; fails_when=an object that looks like a drawn element is taken in any field of any kind, nested ones included; why_new=outside review of Cycle 0198's plan (a record could pass an element), for every family since Cycle 0211; seam=none
test('an object that imitates a drawn element is refused in every field of every kind', async () => {
  // Arrange
  const forged = { tag: 'button', attributes: { id: 'x' }, children: ['Run'] }
  const version = await newestExplainerVersion()
  const families = await loadExplainerFamilies()

  // Act
  const taken: string[] = []
  const counts: Record<string, number> = {}
  for (const { module } of families)
    for (const record of EXPLAINER_SAMPLES[module]?.records ?? []) {
      // The id is checked first, before a record is read at all.
      const places = placesOf(record).filter((path) => path !== 'id')
      counts[String(record.kind)] = places.length
      for (const path of places) {
        const outcome = await outcomeOf([withValueAt(record, path, forged)], {
          contentHtml: slotsOf([record]),
          version,
          sources: EXPLAINER_SAMPLES[module]!.sources,
          earlier: EXPLAINER_SAMPLES[module]!.earlier,
        })
        if (!outcome.includes('must be corrected:'))
          taken.push(`${String(record.kind)} ${path}`)
      }
    }

  // Assert: a sample of every kind was tried, each in more places than the four fields of every record.
  assert.deepEqual(
    Object.keys(counts),
    families.flatMap(({ kinds }) => [...kinds.keys()]),
  )
  assert.ok(Object.values(counts).every((count) => count > 5))
  assert.deepEqual(taken, [])
})

// Value: protects=the reader with an older Codebook, or with a browser that blocks the script: no control that does nothing, and the same page under the Study's stricter policy later; fails_when=a figure is printed with a control outside its hidden ones, with a style or an event attribute, or without the sentence that says how to operate it; why_new=outside review of Cycle 0198's plan, for every family since Cycle 0211; seam=none
test('every figure is printed without a visible control, a style or an event attribute, and says how to operate it', async () => {
  // Arrange
  const version = await newestExplainerVersion()

  // Act / Assert
  for (const { module } of await loadExplainerFamilies())
    for (const record of EXPLAINER_SAMPLES[module]?.records ?? []) {
      const kind = String(record.kind)
      const html = await outcomeOf([record], {
        version,
        sources: EXPLAINER_SAMPLES[module]!.sources,
        earlier: EXPLAINER_SAMPLES[module]!.earlier,
      })
      const visible = html.replace(
        /<(\w+)(?: class="[^"]*")? data-control hidden>.*?<\/\1>/gs,
        '',
      )
      assert.match(html, new RegExp(`data-explainer="${kind}"`))
      assert.doesNotMatch(visible, /<(?:button|input|select|output)\b/, kind)
      assert.doesNotMatch(html, /<[^>]*\s(?:style|on[a-z]+)=/, kind)
      assert.ok(
        html.includes(
          'To operate this figure, open this Wiki with the newest Codebook.',
        ),
        kind,
      )
    }
})
