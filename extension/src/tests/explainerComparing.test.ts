import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  MORNING_DIFF,
  RECIPES_TOGGLE,
  SHOP_COMMIT,
  SHOP_EARLIER,
  SHOP_SOURCES,
  SHOP_TREEMAP,
  STORES_MATRIX,
} from './utils/comparingRecords'
import { outcomeOf, withValueAt } from './utils/explainerOutcomeOf'
import type { ExplainerRecord } from './utils/explainerRecords'

/** Draws one record of the invented shop, or answers the refusal. */
const drawn = (
  record: ExplainerRecord,
  files: {
    sources?: Record<string, string[]>
    earlier?: Record<string, Record<string, string[]>>
  } = {},
): Promise<string> =>
  outcomeOf([record], {
    version: 3,
    sources: files.sources ?? SHOP_SOURCES,
    earlier: files.earlier ?? SHOP_EARLIER,
  })

/** The text a reader sees in a piece of markup, its white space as single spaces. */
const textOf = (html: string): string =>
  html
    .replaceAll('<wbr>', '')
    .replace(/<[^>]*>/g, ' ')
    .replaceAll('&quot;', '"')
    .replaceAll('&#39;', "'")
    .replaceAll('&gt;', '>')
    .replaceAll('&lt;', '<')
    .replaceAll('&amp;', '&')
    .replace(/\s+/g, ' ')
    .trim()

/** The drawn lines of code: the sign of the line, its number and its text; a folded one in brackets. */
const codeLinesOf = (html: string): string[] =>
  [
    ...html.matchAll(
      /<(span|del|ins) class="xp-line"(?: data-line="(\d+)")?([^>]*)>((?:[^<]|<\/?i\b[^>]*>)*)\n<\/\1>/g,
    ),
  ].map(([, tag, line = '', more = '', text = '']) => {
    const sign = { del: '-', ins: '+' }[tag ?? ''] ?? ' '
    const written = `${sign}${line}|${textOf(text)}`
    return more.includes('data-fold') ? `(${written})` : written
  })

/** The parts of a drawn Literate Diff, each as its markup. */
const partsOf = (html: string): string[] =>
  (html.split('<ol class="xc-parts">')[1]?.split('</ol>')[0] ?? '')
    .split('<li>')
    .slice(1)

// Value: protects=the reader who asks what one change made different; fails_when=a line of one version is missing, is given to the other, or carries another number than in its file; why_new=Cycle 0211; seam=the invented shop's two versions; surviving=how the switch looks (Reader DOM check)
test('a Before / After Toggle holds the lines of both versions with the numbers they have there, and the sentence of each', async () => {
  // Act
  const html = await drawn(RECIPES_TOGGLE)

  // Assert
  assert.deepEqual(codeLinesOf(html), [
    ' 8|export async function listRecipes(season) {',
    "-9|const recipes = await db.select('recipes').where({ season }).sort('title')",
    '-10|for (const recipe of recipes) {',
    "-11|recipe.ingredients = await db.find('ingredients', recipe.id)",
    '-12|}',
    '-13|return recipes',
    '+9|return db',
    "+10|.select('recipes')",
    "+11|.join('ingredients')",
    '+12|.where({ season })',
    "+13|.sort('title')",
    ' 14|}',
  ])
  const words = textOf(html)
  assert.ok(words.includes('Before Every recipe asks for its ingredients.'))
  assert.ok(words.includes('After The database joins both tables.'))
  assert.ok(words.includes('Reasoning each await goes to the database'))
  assert.ok(words.includes('src/recipes.ts:8–14 at 3f2a91c04e, 2026-11-02'))
  assert.ok(html.includes('<a href="vscode://sample/src/recipes.ts:8">'))
})

// Value: protects=the reader who trusts that a switched figure shows what really stood in the file; fails_when=the comparison loses, repeats or reorders a line of either version for any mixture of added, removed and equal lines; why_new=Cycle 0211 (Codebook compares the versions itself); seam=files of a few repeated lines, made from a fixed seed
test('for any two versions the figure holds exactly the lines of the earlier file and exactly those of the present one', async () => {
  // Arrange: a small alphabet makes many equal lines, where a comparison can go wrong.
  let seed = 7
  const next = (most: number): number => {
    seed = (seed * 48_271) % 2_147_483_647
    return seed % most
  }
  const fileOf = (length: number): string[] =>
    Array.from({ length }, () => `line ${'abcd'[next(4)]}`)
  const wrong: string[] = []

  // Act
  for (let round = 0; round < 150; round += 1) {
    const now = [...fileOf(next(4)), 'kept', ...fileOf(next(9))]
    const was = [...fileOf(next(4)), 'kept', ...fileOf(next(9)), 'old last']
    const html = await drawn(
      {
        ...RECIPES_TOGGLE,
        code: { path: 'a.ts', line: 1, endLine: now.length },
      },
      {
        sources: { 'a.ts': now },
        earlier: { [SHOP_COMMIT]: { 'a.ts': was } },
      },
    )
    const lines = codeLinesOf(html)
    const textsWithout = (sign: string): string[] =>
      lines
        .filter((line) => !line.startsWith(sign))
        .map((line) => line.split('|')[1] ?? '')
    if (
      textsWithout('-').join() !== now.join() ||
      textsWithout('+').join() !== was.join()
    )
      wrong.push(`${was.join()} -> ${now.join()}: ${html.slice(0, 200)}`)
  }

  // Assert
  assert.deepEqual(wrong, [])
})

// Value: protects=the reader from a figure that switches between two equal pictures or back to nothing; fails_when=a piece that did not change, or that is new as a whole, is drawn; why_new=Cycle 0211; seam=none
test('a Before / After Toggle is refused for a piece that did not change and for one that is new, and the refusal names the lines that changed', async () => {
  // Act
  const unchanged = await drawn(
    withValueAt(withValueAt(RECIPES_TOGGLE, 'code.line', 1), 'code.endLine', 5),
  )
  const added = await drawn(
    withValueAt(
      withValueAt(
        withValueAt(RECIPES_TOGGLE, 'code.path', 'src/morning.ts'),
        'code.line',
        12,
      ),
      'code.endLine',
      13,
    ),
  )

  // Assert
  assert.match(
    unchanged,
    /“one-query” code: lines 1–5 of src\/recipes\.ts are the same in 3f2a91c04e, so there is nothing to switch\. Changed there: 9–13\. “commit” has to be the one before the change: “git rev-parse HASH~1” gives the one before HASH, which made it\.$/,
  )
  assert.match(
    added,
    /“one-query” code: lines 12–13 of src\/morning\.ts did not stand in 3f2a91c04e, so there is no before\./,
  )
})

// Value: protects=the chat that names a tag or a commit that is not there, which corrects it in one more try, and the reader from an invented earlier version; fails_when=a name that can move is taken, or a missing version is drawn; why_new=Cycle 0211; seam=a reader without that commit; surviving=Git itself (wikiEarlierVersions.test.ts)
test('a figure that compares versions is refused for the name of a tag and for a version that is not there', async () => {
  // Act
  const tag = await drawn({ ...RECIPES_TOGGLE, commit: 'v1.2.0' })
  const missing = await drawn({ ...RECIPES_TOGGLE, commit: 'aaaaaaa' })
  const diff = await drawn({ ...MORNING_DIFF, commit: 'HEAD~1' })

  // Assert
  assert.match(
    tag,
    /“one-query” commit: must be the hash of a commit, 7 or more of its digits; “git rev-list -n 1 NAME” gives that of a tag or a branch\.$/,
  )
  assert.match(
    missing,
    /“one-query” commit: this repository holds no commit “aaaaaaa”\.$/,
  )
  assert.match(diff, /“start-together” commit: must be the hash of a commit/)
})

// Value: protects=the reader who follows a change in the order that explains it; fails_when=a part shows lines it does not speak of, hides what its lines replaced although no other part shows it, or loses what stays around them; why_new=Cycle 0211; seam=the invented shop's two versions; surviving=the folding itself (Reader DOM check)
test('each part of a Literate Diff shows its own lines, with those they replaced only when no other part shows them', async () => {
  // Act
  const apart = partsOf(await drawn(MORNING_DIFF))
  const together = partsOf(
    await drawn({ ...MORNING_DIFF, parts: MORNING_DIFF.parts.slice(1) }),
  )

  // Assert
  assert.deepEqual(codeLinesOf(apart[0] ?? ''), [
    " 1|import { lightOven, mixDough, openTill } from './kitchen'",
    ' 2|',
    ' 3|/** What has to be done before the shop opens. */',
    ' 4|export async function prepareMorning() {',
    '-5|const oven = await lightOven()',
    '-6|const dough = await mixDough()',
    '-7|const till = await openTill()',
    ' 8|return { oven, dough, till }',
    ' 9|}',
  ])
  assert.deepEqual(codeLinesOf(apart[1] ?? '').slice(2), [
    ' 3|/** What has to be done before the shop opens. */',
    ' 4|export async function prepareMorning() {',
    '+5|const [oven, dough, till] = await Promise.all([',
    '+6|lightOven(),',
    '+7|mixDough(),',
    '+8|openTill(),',
    '+9|])',
    ' 10|return { oven, dough, till }',
    ' 11|}',
  ])
  assert.deepEqual(
    codeLinesOf(together[0] ?? '').filter((line) => line.startsWith('-')),
    [
      '-|const oven = await lightOven()',
      '-|const dough = await mixDough()',
      '-|const till = await openTill()',
    ],
  )
})

// Value: protects=the reader who reads the lines around a part as they stand in the file; fails_when=a changed line that no part shows is passed over, so two lines look like neighbours that are none; seam=two small versions of a file
test('the lines around a part of a Literate Diff stop at a change it does not show, so they run without a gap', async () => {
  // Arrange
  const files = {
    sources: { 'a.ts': ['start()', 'const kept = 1', 'each()', 'stop()'] },
    earlier: {
      [SHOP_COMMIT]: {
        'a.ts': ['begin()', 'const kept = 1', 'loop()', 'stop()'],
      },
    },
  }
  const partOf = (change: string, line: number, has: string) => ({
    title: 'A part',
    text: 'Its reason.',
    change,
    path: 'a.ts',
    line,
    has,
  })

  // Act
  const [first, kept] = partsOf(
    await drawn(
      {
        ...MORNING_DIFF,
        parts: [
          partOf('added', 1, 'start()'),
          partOf('same', 2, 'const kept = 1'),
        ],
      },
      files,
    ),
  )

  // Assert
  assert.deepEqual(codeLinesOf(first ?? ''), [
    '-|begin()',
    '+1|start()',
    ' 2|const kept = 1',
  ])
  assert.deepEqual(codeLinesOf(kept ?? ''), [' 2|const kept = 1'])
})

// Value: protects=the reader who takes the figure for the whole change; fails_when=a changed place no part shows is not named, or one that is shown is named again; why_new=Cycle 0211; seam=none
test('a Literate Diff names what else changed in its files and is shown by no part', async () => {
  // Act
  const html = await drawn(MORNING_DIFF)
  const complete = await drawn({
    ...MORNING_DIFF,
    parts: [
      ...MORNING_DIFF.parts,
      {
        title: 'A constant',
        text: 'It counts them.',
        change: 'added',
        path: 'src/morning.ts',
        line: 13,
        has: 'JOBS = 3',
      },
    ],
  })

  // Assert
  assert.ok(
    textOf(html).includes(
      'Also changed in these files since then, and not explained here: src/morning.ts:12–13',
    ),
  )
  assert.doesNotMatch(textOf(complete), /not explained here/)
})

// Value: protects=the reader who looks at what the figure leaves out; fails_when=with many changes the first ones are named, often imports, and not the largest; seam=a file whose changes grow downwards
test('with many changes that no part shows, a Literate Diff names the six largest in the order of the file and counts the others', async () => {
  // Arrange: eight changed places of one to eight lines, a kept line between them.
  const versionOf = (word: string): string[] =>
    Array.from({ length: 8 }, (_nothing, place) => [
      ...Array.from({ length: place + 1 }, () => `${word} ${place + 1}`),
      `kept ${place + 1}`,
    ]).flat()
  const part = (line: number) => ({
    title: 'What stays',
    text: 'Its reason.',
    change: 'same',
    path: 'a.ts',
    line,
    has: 'kept',
  })

  // Act
  const html = await drawn(
    {
      ...MORNING_DIFF,
      parts: [
        { ...part(1), change: 'added', has: 'now 1' },
        { ...part(5), has: 'kept 2' },
      ],
    },
    {
      sources: { 'a.ts': versionOf('now') },
      earlier: { [SHOP_COMMIT]: { 'a.ts': versionOf('was') } },
    },
  )

  // Assert
  assert.equal(
    textOf(html.split('<div class="xc-rest">')[1]?.split('</div>')[0] ?? ''),
    'Also changed in these files since then, and not explained here: a.ts:6–8 , 3 lines replaced a.ts:10–13 , 4 lines replaced a.ts:15–19 , 5 lines replaced a.ts:21–26 , 6 lines replaced a.ts:28–34 , 7 lines replaced a.ts:36–43 , 8 lines replaced 1 place more',
  )
})

// Value: protects=the reader from a part that calls an old line new, or a line that stays gone; fails_when=the chat's word for a line is not compared with the two versions; why_new=Cycle 0211; seam=none
test('a part of a Literate Diff is refused when its line did not change the way it says, with the lines that did', async () => {
  // Arrange
  const partWith = (change: string, line: number, has: string) => ({
    ...MORNING_DIFF,
    parts: [
      MORNING_DIFF.parts[0],
      { ...MORNING_DIFF.parts[2], change, line, has },
    ],
  })

  // Act
  const notAdded = await drawn(partWith('added', 10, 'return { oven'))
  const notRemoved = await drawn(partWith('removed', 8, 'return { oven'))
  const notTheSame = await drawn(partWith('same', 5, 'Promise.all(['))
  const wrongLine = await drawn(partWith('removed', 7, 'await lightOven()'))

  // Assert
  assert.match(
    notAdded,
    /parts\[1\]\.change: line 10 of src\/morning\.ts stands in 3f2a91c04e too, so it was not added\. Changed there: 5–9, 12–13\./,
  )
  assert.match(
    notRemoved,
    /parts\[1\]\.change: line 8 of the earlier version still stands in src\/morning\.ts, so it was not removed\./,
  )
  assert.match(
    notTheSame,
    /parts\[1\]\.change: line 5 of src\/morning\.ts is new since 3f2a91c04e: write "change": "added"\./,
  )
  assert.match(
    wrongLine,
    /parts\[1\]\.line: src\/morning\.ts at 3f2a91c04e:7 does not hold the piece in “has”\. It stands on line 5\./,
  )
})

// Value: protects=the reader from “the same in both versions” or “removed since” about a line of which that is not true; fails_when=only the first line of a range is compared, or a range names the lines between its own; why_new=review of Cycle 0211; seam=two small versions of a file
test('a range of a Literate Diff is called the same only when all of it is, and a removed or an added one names no line between that stayed', async () => {
  // Arrange: line 2 went, line 5 became another, a line came at the end.
  const files = {
    sources: { 'a.ts': ['one', 'three', 'four', 'new five', 'six', 'seven'] },
    earlier: {
      [SHOP_COMMIT]: {
        'a.ts': ['one', 'two', 'three', 'four', 'old five', 'six'],
      },
    },
  }
  const partOf = (
    change: string,
    line: number,
    endLine: number,
    has: string,
  ) => ({
    title: 'A part',
    text: 'Why.',
    change,
    path: 'a.ts',
    line,
    endLine,
    has,
  })
  const placesOf = (html: string): string[] =>
    partsOf(html).map((part) =>
      textOf(part.match(/<p class="xp-at">(.*?)<\/p>/s)?.[1] ?? ''),
    )

  // Act
  const notAll = await drawn(
    {
      ...MORNING_DIFF,
      parts: [partOf('added', 4, 4, 'new five'), partOf('same', 2, 5, 'three')],
    },
    files,
  )
  const apart = await drawn(
    {
      ...MORNING_DIFF,
      parts: [
        partOf('removed', 2, 5, 'two'),
        partOf('added', 4, 6, 'new five'),
        partOf('same', 2, 3, 'three'),
      ],
    },
    files,
  )

  // Assert
  assert.match(
    notAll,
    /parts\[1\]\.endLine: lines 2–5 of a\.ts are not all the same in 3f2a91c04e\. Changed there: 4\. End before that, or cite it as "added" or "removed"\./,
  )
  assert.deepEqual(placesOf(apart), [
    'a.ts:2, 5 at 3f2a91c04e, removed since',
    'a.ts:4 , 6',
    'a.ts:2–3 , the same in both versions',
  ])
})

// Value: protects=the chat that reads the change with `git diff`, and the reader who sees a new function whole; fails_when=an added function's comment sign is given to the function below it, so the chat's true line is refused; why_new=review of Cycle 0211; seam=what Git 2.98 printed for these versions, written here by hand
test('a function added above another that begins alike is shown whole, on the lines where Git shows it', async () => {
  // Arrange
  const functionOf = (name: string): string[] => [
    '/**',
    ` * ${name}`,
    ' */',
    `function ${name}() {`,
    '  go()',
    '}',
    '',
  ]

  // Act
  const html = await drawn(
    {
      ...MORNING_DIFF,
      parts: [
        {
          title: 'A new function',
          text: 'Why.',
          change: 'added',
          path: 'a.ts',
          line: 8,
          has: '/**',
        },
        {
          title: 'What stays',
          text: 'Why.',
          change: 'same',
          path: 'a.ts',
          line: 18,
          has: 'function last()',
        },
      ],
    },
    {
      sources: {
        'a.ts': ['first', 'added', 'last'].flatMap(functionOf),
      },
      earlier: {
        [SHOP_COMMIT]: { 'a.ts': ['first', 'last'].flatMap(functionOf) },
      },
    },
  )

  // Assert: `git diff` says “@@ -7,0 +8,7 @@”.
  assert.deepEqual(
    codeLinesOf(partsOf(html)[0] ?? '').filter((line) => line.startsWith('+')),
    [
      '+8|/**',
      '+9|* added',
      '+10|*/',
      '+11|function added() {',
      '+12|go()',
      '+13|}',
      '+14|',
    ],
  )
})

// Value: protects=the reader of a change that adds or deletes a file, which most changes do; fails_when=such a part is refused, a file that still stands is called gone, or lines that parts explain are listed as not explained; why_new=review of Cycle 0211; seam=none
test('a Literate Diff tells code that moved into a new file and a file that is gone, and says so at its place', async () => {
  // Arrange: tax() moved from a.ts to tax.ts, rate.ts is new as well, and old.ts was deleted.
  const files = {
    sources: {
      'a.ts': ["import { tax } from './tax'", 'price()', 'end()'],
      'tax.ts': [
        'export function tax() {}',
        'const UNIT = 1',
        'const LEFT = 3',
      ],
      'rate.ts': ['export const RATE = 2'],
    },
    earlier: {
      [SHOP_COMMIT]: {
        'a.ts': ['price()', 'function tax() {}', 'end()'],
        'old.ts': ['export const OLD = 1'],
      },
    },
  }
  const partOf = (change: string, path: string, line: number, has: string) => ({
    title: 'A part',
    text: 'Why.',
    change,
    path,
    line,
    has,
  })
  const parts = [
    partOf('removed', 'a.ts', 2, 'function tax()'),
    { ...partOf('added', 'tax.ts', 1, 'function tax()'), endLine: 1 },
    partOf('added', 'rate.ts', 1, 'RATE = 2'),
    partOf('added', 'a.ts', 1, 'import { tax }'),
    { ...partOf('added', 'tax.ts', 2, 'UNIT = 1'), endLine: 2 },
    partOf('removed', 'old.ts', 1, 'OLD = 1'),
  ]

  // Act
  const html = await drawn({ ...MORNING_DIFF, parts }, files)
  const wrongSign = await drawn(
    {
      ...MORNING_DIFF,
      parts: [
        partOf('removed', 'tax.ts', 1, 'function tax()'),
        partOf('added', 'old.ts', 1, 'OLD = 1'),
      ],
    },
    files,
  )

  // Assert
  const words = textOf(html)
  assert.ok(words.includes('a.ts:2 at 3f2a91c04e, removed since'))
  assert.ok(
    words.includes('tax.ts:1 , in a file that did not stand in 3f2a91c04e'),
  )
  assert.ok(words.includes('old.ts:1 at 3f2a91c04e, gone with its file'))
  // Two parts explain all of a.ts, and two the first lines of tax.ts, although parts of other files stand between them.
  assert.ok(words.includes('not explained here: tax.ts:3 To operate'), words)
  assert.deepEqual(wrongSign.split('\n- ').slice(1), [
    '“start-together” parts[0].path: “tax.ts” does not stand in 3f2a91c04e.',
    '“start-together” parts[1].path: “old.ts” is no file of the source index (includedSources).',
  ])
})

// Value: protects=the reader from a “before” that is another file; fails_when=any path of the history is taken for the earlier name of a file; why_new=review of Cycle 0211 (logout.ts was drawn as what login.ts was); seam=none
test('an earlier path is refused when the file stood under its own, when the other file still stands, and when hardly a line is the same', async () => {
  // Arrange
  const LOGIN = ['export function login() {', '  return check()', '}']
  const LOGOUT = ['export function logout() {', '  return clear()', '}']
  const toggle = {
    ...RECIPES_TOGGLE,
    code: { path: 'login.ts', line: 1, endLine: 3 },
    oldPath: 'logout.ts',
  }

  // Act
  const itsOwn = await drawn(toggle, {
    sources: { 'login.ts': LOGIN },
    earlier: { [SHOP_COMMIT]: { 'login.ts': LOGIN, 'logout.ts': LOGOUT } },
  })
  const stillThere = await drawn(toggle, {
    sources: { 'login.ts': LOGIN, 'logout.ts': LOGOUT },
    earlier: { [SHOP_COMMIT]: { 'logout.ts': LOGOUT } },
  })
  const another = await drawn(toggle, {
    sources: { 'login.ts': LOGIN },
    earlier: { [SHOP_COMMIT]: { 'logout.ts': LOGOUT } },
  })
  const twoNames = await drawn(
    {
      ...MORNING_DIFF,
      parts: [
        {
          ...MORNING_DIFF.parts[1],
          path: 'login.ts',
          line: 1,
          has: 'function login()',
          oldPath: 'sign-in.ts',
        },
        {
          ...MORNING_DIFF.parts[1],
          path: 'login.ts',
          line: 1,
          has: 'function login()',
        },
      ],
    },
    {
      sources: { 'login.ts': LOGIN },
      earlier: {
        [SHOP_COMMIT]: { 'sign-in.ts': ['', '  return check()', '}'] },
      },
    },
  )

  // Assert
  assert.match(
    itsOwn,
    /“one-query” oldPath: “login\.ts” stood in 3f2a91c04e under this path, so it had no other one\. Leave oldPath out\./,
  )
  assert.match(
    stillThere,
    /“one-query” oldPath: “logout\.ts” still stands in the project, so login\.ts is another file and not its new name\./,
  )
  assert.match(
    another,
    /“one-query” oldPath: too few lines of “logout\.ts” at 3f2a91c04e stand in login\.ts, so nothing shows that it is the same file\./,
  )
  assert.match(
    twoNames,
    /parts\[1\]\.oldPath: parts\[0\] names “sign-in\.ts” as the path of login\.ts at the commit; every part of one file has to name the same\./,
  )
})

// Value: protects=a file that had another path before, and the reader of a long change: at most 200 lines at once; fails_when=the earlier path is not read, or a part grows as long as the change; seam=none
test('a renamed file is compared with its earlier path, and a part longer than 200 lines has to choose some of them', async () => {
  // Arrange
  const now = Array.from(
    { length: 240 },
    (_nothing, index) => `now ${index + 1}`,
  )
  const files = {
    sources: { 'new.ts': ['first', ...now] },
    earlier: { [SHOP_COMMIT]: { 'old.js': ['first', 'was'] } },
  }
  const part = {
    title: 'All of it',
    text: 'It was written anew.',
    change: 'added',
    path: 'new.ts',
    oldPath: 'old.js',
    line: 2,
    has: 'now 1',
  }
  const recordWith = (second: object): ExplainerRecord => ({
    ...MORNING_DIFF,
    parts: [{ ...part, endLine: 5 }, second],
  })

  // Act
  const chosen = await drawn(
    recordWith({ ...part, line: 20, endLine: 22, has: 'now 19' }),
    files,
  )
  const whole = await drawn(recordWith({ ...part }), files)

  // Assert
  assert.deepEqual(
    codeLinesOf(partsOf(chosen)[1] ?? '').filter((line) =>
      line.startsWith('+'),
    ),
    ['+20|now 19', '+21|now 20', '+22|now 21'],
  )
  assert.match(
    whole,
    /parts\[1\]\.line: the lines that changed together there are 241; at most 200 fit\. Choose some of them with line and endLine\./,
  )
})

// Value: protects=a secret that was taken out of the code and still stands in its history; fails_when=the earlier version is drawn without the search for secrets, or a sentence may repeat what it hides; why_new=Cycle 0211 (figures show earlier versions for the first time); seam=none (the real search)
test('a secret of the earlier version is hidden in the figure, and no word of the page may repeat it', async () => {
  // Arrange
  const files = {
    sources: { 'a.ts': ['const start = 1', 'const token = read()'] },
    earlier: {
      [SHOP_COMMIT]: {
        'a.ts': ['const start = 1', "const token = 'low-entropy-sample'"],
      },
    },
  }
  const record = {
    ...RECIPES_TOGGLE,
    code: { path: 'a.ts', line: 1, endLine: 2 },
  }

  // Act
  const html = await drawn(record, files)
  const repeated = await drawn(
    { ...record, before: 'It was low-entropy-sample.' },
    files,
  )

  // Assert
  assert.deepEqual(codeLinesOf(html), [
    ' 1|const start = 1',
    '-2|const token = [masked]',
    '+2|const token = read()',
  ])
  assert.match(
    repeated,
    /records\[0\]\.before repeats a text that Codebook hides on line 2 of a\.ts at 3f2a91c, because it can be a secret\./,
  )
  assert.doesNotMatch(html + repeated, /low-entropy-sample/)
})

// Value: protects=a value that Codebook hides in one version of a file and that stands open in the other, under a name that says nothing; fails_when=each version is searched for secrets alone, or a refusal repeats the line; why_new=review of Cycle 0211 (the page refused the word and printed the value); seam=none (the real search)
test('a value that one version hides is hidden in the other version too, whichever is older and however short its words are', async () => {
  // Arrange: a named password, and calls that pass the same text without a name.
  const named = (value: string): string[] => [
    'export const settings = {',
    `  dbPassword: '${value}',`,
    '}',
  ]
  const passed = (value: string): string[] => [
    `connect('admin', '${value}')`,
    'start()',
  ]
  const between = (
    was: string[],
    now: string[],
    record: ExplainerRecord,
  ): Promise<string> =>
    drawn(record, {
      sources: { 'db.ts': now },
      earlier: { [SHOP_COMMIT]: { 'db.ts': was } },
    })
  const toggleOf = (endLine: number): ExplainerRecord => ({
    ...RECIPES_TOGGLE,
    code: { path: 'db.ts', line: 1, endLine },
  })
  const secrets = ['winter-lake-77', 'winter lake at dawn', 'abc12']

  // Act
  const pages = await Promise.all(
    secrets.flatMap((value) => [
      between(passed(value), named(value), toggleOf(3)),
      between(named(value), passed(value), toggleOf(2)),
    ]),
  )
  const cited = await between(passed(secrets[0]!), named(secrets[0]!), {
    ...MORNING_DIFF,
    parts: [
      {
        ...MORNING_DIFF.parts[0],
        path: 'db.ts',
        line: 1,
        has: "connect('admin'",
      },
      {
        ...MORNING_DIFF.parts[1],
        path: 'db.ts',
        line: 1,
        has: 'export const settings',
      },
    ],
  })

  // Assert
  assert.deepEqual(codeLinesOf(pages[0]!), [
    '-1|[masked]',
    '-2|start()',
    '+1|export const settings = {',
    '+2|dbPassword: [masked],',
    '+3|}',
  ])
  assert.deepEqual(codeLinesOf(pages[1]!).slice(3), [
    '+1|[masked]',
    '+2|start()',
  ])
  assert.match(cited, /nothing of db\.ts at 3f2a91c04e:1 is shown, because it/)
  for (const page of [...pages, cited])
    assert.doesNotMatch(page, /winter|lake|dawn|abc12/)
})

// Value: protects=a value that a page hides in one earlier version and shows in another, when today's file has neither; fails_when=only the two versions of one figure are read together; why_new=self review of the repairs of Cycle 0211; seam=none
test('a value that one earlier version hides is hidden in every other version a page shows', async () => {
  // Arrange: first the call held the password, then a setting, then neither.
  const olderCommit = '5e6f708192a3b4c5d6e7f8091a2b3c4d5e6f7081'
  const toggleOf = (id: string, commit: string): ExplainerRecord => ({
    ...RECIPES_TOGGLE,
    id,
    commit,
    code: { path: 'db.ts', line: 1, endLine: 2 },
  })

  // Act
  const page = await outcomeOf(
    [toggleOf('older', olderCommit), toggleOf('newer', SHOP_COMMIT)],
    {
      version: 3,
      sources: { 'db.ts': ['connect(settings)', 'start()'] },
      earlier: {
        [olderCommit]: {
          'db.ts': ["connect('admin', 'winter-lake-77')", 'start()'],
        },
        [SHOP_COMMIT]: {
          'db.ts': ["const dbPassword = 'winter-lake-77'", 'start()'],
        },
      },
    },
  )

  // Assert
  assert.deepEqual(codeLinesOf(page), [
    '-1|[masked]',
    '+1|connect(settings)',
    ' 2|start()',
    '-1|const dbPassword = [masked]',
    '+1|connect(settings)',
    ' 2|start()',
  ])
})

// Value: protects=the reader of a toggle that switches between two equal pictures; fails_when=a change nobody can see, white space at the end of a line or a hidden value, counts as a change; why_new=review of Cycle 0211; seam=none
test('a Before / After Toggle is refused where no reader could see what changed', async () => {
  // Arrange
  const toggle = {
    ...RECIPES_TOGGLE,
    code: { path: 'a.ts', line: 1, endLine: 2 },
  }
  const between = (was: string[], now: string[]): Promise<string> =>
    drawn(toggle, {
      sources: { 'a.ts': now },
      earlier: { [SHOP_COMMIT]: { 'a.ts': was } },
    })

  // Act
  const blanks = await between(['\uFEFFopen()  ', 'end()'], ['open()', 'end()'])
  const hidden = await between(
    ["const token = 'low-entropy-one'", 'end()'],
    ["const token = 'low-entropy-two'", 'end()'],
  )
  const emptied = await between(['open()', 'end()'], [])

  // Assert
  assert.match(
    blanks,
    /code: lines 1–2 of a\.ts are the same in 3f2a91c04e, so there is nothing to switch\. The file is the same in both versions\./,
  )
  assert.match(
    hidden,
    /code: lines 1–2 of a\.ts would look the same in 3f2a91c04e: what changed there can be a secret, so Codebook hides it\./,
  )
  assert.match(
    emptied,
    /“one-query” code\.line: lies after the last line of the file, 0\./,
  )
})

// Value: protects=the reader of a very long line, such as a list of classes, who has to see what changed in it; fails_when=the line is cut at its end and both versions look alike; why_new=review of Cycle 0211; seam=none
test('a changed line that is too long to be shown whole is cut around what changed in it', async () => {
  // Arrange: the change stands behind 540 characters that repeat.
  const longLine = (last: string): string =>
    `const names = '${'flex items-center '.repeat(30)}${last}'`

  // Act
  const lines = codeLinesOf(
    await drawn(
      { ...RECIPES_TOGGLE, code: { path: 'a.ts', line: 1, endLine: 2 } },
      {
        sources: { 'a.ts': [longLine('p-4'), 'end()'] },
        earlier: { [SHOP_COMMIT]: { 'a.ts': [longLine('p-2'), 'end()'] } },
      },
    ),
  )

  // Assert
  assert.match(
    lines[0]!,
    /^-1\|….*items-center p-2' \[cut: this line has 559 characters\]$/,
  )
  assert.match(
    lines[1]!,
    /^\+1\|….*items-center p-4' \[cut: this line has 559 characters\]$/,
  )
})

/** The cells of a drawn Comparison Matrix by row, without the name each carries for a narrow page. */
const matrixOf = (html: string): string[][] =>
  [...html.matchAll(/<tr role="row"><th scope="row".*?<\/tr>/gs)].map(([row]) =>
    [...row.matchAll(/<t([hd])[^>]*>(.*?)<\/t\1>/gs)].map(([, , cell]) =>
      textOf((cell ?? '').replace(/<b class="xc-of".*?<\/b>/, '')),
    ),
  )

// Value: protects=the reader who has to know which values the source shows and which are only reasoning; fails_when=a cell loses its proof, stands under another thing, a value that no line shows looks like one that does, or a piece missing from some lines is said to be missing from the source; why_new=Cycle 0211; seam=the invented shop; surviving=narrowing (Reader DOM check)
test('a Comparison Matrix puts each value under its thing with its line, with what the source does not hold, or with the word Reasoning', async () => {
  // Act
  const html = await drawn(STORES_MATRIX)

  // Assert
  assert.deepEqual(matrixOf(html), [
    ['After a restart', 'gone line 4', 'kept line 12', 'kept line 15'],
    [
      'Old sessions',
      'Not found no “delete” in lines 3–8',
      'stay for ever Reasoning no “unlink” in file-store.ts',
      'deleted line 11 Reasoning somebody has to call drop',
    ],
    [
      'Several servers',
      'no Reasoning each process has its own',
      'no Reasoning each server has its disk',
      'yes line 15',
    ],
  ])
  // Only a value that some of the things share narrows the table.
  assert.deepEqual(
    [...html.matchAll(/data-want="(\d)" data-go="(\d)">([^<]*)</g)].map(
      ([, row, column, value]) => `${row},${column} ${value}`,
    ),
    ['0,1 kept', '0,2 kept', '2,0 no', '2,1 no'],
  )
})

// Value: protects=the reader from a table that says “not there” about something that is there; fails_when=what a cell calls missing is not looked for in the lines of its thing, or is looked for in another thing of the same file; why_new=Cycle 0211; seam=none
test('a cell that calls a piece missing is refused when the lines of its thing hold it, in small or capital letters, and only those lines count', async () => {
  // Arrange: line 1 of the file says “Keeps sessions”, the class of the store begins on line 3 and names “sessions” on line 4.
  const withAbsent = (absent: string) =>
    withValueAt(STORES_MATRIX, 'rows.1.cells.1.absent', absent)

  // Act
  const held = await drawn(withAbsent('SESSIONS'))
  const outside = await drawn(withAbsent('keeps sessions'))

  // Assert
  assert.match(
    held,
    /rows\[1\]\.cells\[1\]\.absent: src\/memory-store\.ts holds this piece on line 4\. Cite that line, or name a piece that is really missing\./,
  )
  assert.match(textOf(outside), /Not found no “keeps sessions” in lines 3–8/)
  assert.doesNotMatch(textOf(outside), /Not in the source/)
})

// Value: protects=the reader from “Not found” about code that is there; fails_when=a piece is looked for line by line or sign by sign, so a formatter's line break, the other quote mark, a comma before a closing bracket or a character nobody sees hides it; why_new=review of Cycle 0211 (`db.select(` was called missing from a wrapped chain); seam=none
test('a piece that a formatter wrapped, quoted otherwise or ended with a comma is not called missing, and words that only touch are not taken for it', async () => {
  // Arrange
  const sources = {
    'src/recipes.ts': [
      'export function listRecipes(season) {',
      '  return db',
      "    .select('recipes')",
      '    .page({',
      '      size,',
      '    })',
      '}',
    ],
    'src/none.ts': ['export function none() {}'],
  }
  const cellsWith = (absent: string) => [
    { thing: 'recipes', absent },
    { thing: 'none', absent },
  ]
  const drawnWith = (absent: string): Promise<string> =>
    drawn(
      {
        id: 'readers',
        kind: 'comparison-matrix',
        title: 'Who reads the database',
        point: 'Only listRecipes does.',
        things: [
          {
            id: 'recipes',
            label: 'listRecipes',
            path: 'src/recipes.ts',
            line: 1,
            has: 'function listRecipes',
          },
          {
            id: 'none',
            label: 'none',
            path: 'src/none.ts',
            line: 1,
            has: 'function none',
          },
        ],
        rows: [
          { property: 'Reads', cells: cellsWith(absent) },
          { property: 'Deletes', cells: cellsWith('delete') },
        ],
      },
      { sources },
    )

  // Act
  const wrapped = await drawnWith('db.select(')
  const quoted = await drawnWith('select("recipes")')
  const comma = await drawnWith('{ size }')
  const unseen = await drawnWith('sel\u200Bect')
  const missing = await drawnWith('no ne')

  // Assert
  assert.match(
    wrapped,
    /rows\[0\]\.cells\[0\]\.absent: src\/recipes\.ts holds this piece on lines 2–3\. Cite one of them, or name a piece that is really missing\./,
  )
  assert.match(
    quoted,
    /src\/recipes\.ts holds this piece on line 3\. Cite that/,
  )
  assert.match(comma, /src\/recipes\.ts holds this piece on lines 4–6\./)
  assert.match(unseen, /src\/recipes\.ts holds this piece on line 3\./)
  assert.match(textOf(missing), /Not found no “no ne” in none\.ts/)
})

// Value: protects=the reader from an empty or a doubtful cell; fails_when=a thing lacks a cell of a row, has two, or a value comes without a line, a missing piece or a reason; why_new=Cycle 0211; seam=none
test('a Comparison Matrix is refused with every cell that is missing, stands twice or has no proof', async () => {
  // Arrange
  const [restart, old, servers] = STORES_MATRIX.rows.map(({ cells }) => cells)
  const cellsOfRows = [
    [restart![1], restart![1]],
    [
      old![0],
      { thing: 'memory', value: 'none' },
      { thing: 'file', value: 'stay', line: 4 },
    ],
    [
      { thing: 'cookie', value: 'no', inferred: 'why' },
      servers![1],
      servers![2],
    ],
  ]
  const record = {
    ...STORES_MATRIX,
    rows: STORES_MATRIX.rows.map(({ property }, index) => ({
      property,
      cells: cellsOfRows[index],
    })),
  }

  // Act
  const refusal = await drawn(record)

  // Assert
  assert.deepEqual(refusal.split('\n- ').slice(1), [
    '“stores” rows[0].cells: has none for “memory”; write its value, or “absent” with a piece its source does not hold.',
    '“stores” rows[0].cells: has 2 for “file”; write one.',
    '“stores” rows[0].cells: has none for “database”; write its value, or “absent” with a piece its source does not hold.',
    '“stores” rows[1].cells[1]: needs its proof: a cited line (path, line, has), “absent” with a piece the source does not hold, or “inferred” with the reason.',
    '“stores” rows[1].cells[2]: cites a line with path, line and has together; it has only line.',
    '“stores” rows[2].cells[0].thing: “cookie” is no id of things.',
    '“stores” rows[2].cells: has none for “memory”; write its value, or “absent” with a piece its source does not hold.',
  ])
})

// Value: protects=the reader of a project whose automation or settings stand in a folder with a dot, and the chat that writes “src/” or “./src”; fails_when=the dot of “.github” is taken for the project, or a folder has to be written in one way; why_new=self review of Cycle 0211; seam=none
test('a Treemap takes the whole project, a folder whose name begins with a dot, and a folder written with a slash', async () => {
  // Arrange
  const sources = {
    '.github/workflows/test.yml': ['on: push', 'jobs: {}'],
    '.github/labels.yml': ['- bug'],
    'src/a.ts': ['export const a = 1'],
  }
  const { leaveOut: _leaveOut, ...whole } = SHOP_TREEMAP
  const partOf = (part: string) => [
    {
      part,
      text: 'What runs on a push.',
      path: '.github/workflows/test.yml',
      line: 1,
      has: 'on: push',
    },
  ]

  // Act
  const project = await drawn(
    { ...whole, root: '.', parts: partOf('./.github/') },
    { sources },
  )
  const hidden = await drawn(
    { ...whole, root: '.github/', parts: partOf('.github/workflows') },
    { sources },
  )

  // Assert
  assert.deepEqual(foldersOf(project)[0], [
    'Whole project 4 lines in 3 files',
    '1 .github/ 3 lines, 75%',
    '2 src/a.ts 1 line, 25%',
  ])
  assert.deepEqual(foldersOf(hidden)[0], [
    '.github/ 3 lines in 2 files',
    '1 workflows/test.yml 2 lines, 67%',
    '2 labels.yml 1 line, 33%',
  ])
})

/** The folders a reader can open in a drawn Treemap: each with its sum and the parts below its map. */
const foldersOf = (html: string): string[][] =>
  html
    .split('<div class="xc-panel"')
    .slice(1)
    .map((panel) => panel.split('</ol>')[0] ?? '')
    .map((panel) => [
      textOf(panel.match(/<p class="xc-folder">(.*?)<\/p>/s)?.[1] ?? ''),
      ...[...panel.matchAll(/<li>(.*?)<\/li>/gs)].map(([, item]) =>
        textOf(item ?? ''),
      ),
    ])

// Value: protects=the reader who asks where the code stands; fails_when=a file is counted twice or not at all, a share is of another whole, or a part of a folder has no line in its list; why_new=Cycle 0211 (Codebook counts, not the chat); seam=the invented shop, whose files are counted by hand here
test('a Treemap counts the lines of every indexed file below its root and lists each part of each folder with its size and share', async () => {
  // Act
  const html = await drawn(SHOP_TREEMAP)
  const [root, checkout, pages] = foldersOf(html)

  // Assert: 100 + 20 + 14 + 14 + 13 + 8 lines, without the 17 of the store that is left out.
  assert.deepEqual(root, [
    'src/ 169 lines in 9 files',
    '1 checkout/ 100 lines, 59%',
    '2 pages/ 20 lines, 12%',
    '3 file-store.ts 14 lines, 8%',
    '4 recipes.ts 14 lines, 8%',
    '5 morning.ts 13 lines, 8%',
    '6 memory-store.ts 8 lines, 5%',
  ])
  assert.deepEqual(checkout, [
    'src/checkout/ 100 lines in 3 files',
    '1 steps.ts 60 lines, 60%',
    '2 price.ts 24 lines, 24%',
    '3 payment/card.ts 16 lines, 16%',
  ])
  assert.deepEqual(pages, [
    'src/pages/ 20 lines in 2 files',
    '1 recipes.tsx 11 lines, 55%',
    '2 profile.tsx 9 lines, 45%',
  ])
  const words = textOf(html)
  assert.ok(
    words.includes(
      'src/checkout 100 lines, 59% of src/ Prices and the order of the payment steps. src/checkout/steps.ts:4 Reasoning the pages only call them',
    ),
  )
  assert.ok(
    words.includes(
      'Counted by Codebook in the indexed source, without src/database-store.ts.',
    ),
  )
})

// Value: protects=the reader who compares areas by eye; fails_when=a cell is larger or smaller than its share, cells overlap, or a part of the map is empty; why_new=Cycle 0211; seam=none
test('the cells of a Treemap fill the map without overlap, each as large as its share', async () => {
  // Arrange
  const mapHeight = 320

  // Act
  const html = await drawn(SHOP_TREEMAP)
  const map = html.split('<svg class="xc-map"')[1]?.split('</svg>')[0] ?? ''
  const cells = [
    ...map.matchAll(
      /<rect class="xc-cell[^"]*" x="([\d.]+)%" y="([\d.]+)" width="([\d.]+)%" height="([\d.]+)"/g,
    ),
  ].map((found) => {
    const [x, y, width, height] = found.slice(1).map(Number) as [
      number,
      number,
      number,
      number,
    ]
    return { x, y, right: x + width, bottom: y + height, area: width * height }
  })
  const shares = cells.map(
    ({ area }) => Math.round((area / (100 * mapHeight)) * 1000) / 10,
  )
  const overlapping = cells.filter((one, index) =>
    cells
      .slice(index + 1)
      .some(
        (other) =>
          Math.min(one.right, other.right) - Math.max(one.x, other.x) > 0.05 &&
          Math.min(one.bottom, other.bottom) - Math.max(one.y, other.y) > 0.05,
      ),
  )

  // Assert: 100, 20, 14, 14, 13 and 8 of 169 lines.
  assert.deepEqual(shares, [59.2, 11.8, 8.3, 8.3, 7.7, 4.7])
  assert.deepEqual(overlapping, [])
})

// Value: protects=the reader from words about a folder that is not in the map, and the chat that names one; fails_when=a part outside the root, above its depth, left out, or proved by a line of another folder is drawn; why_new=Cycle 0211; seam=none
test('a Treemap is refused for a part it does not show, a line of another part, and a root without files', async () => {
  // Act
  const outside = await drawn({
    ...SHOP_TREEMAP,
    parts: [
      { ...SHOP_TREEMAP.parts[0], part: 'src/basket' },
      { ...SHOP_TREEMAP.parts[1], part: 'src/checkout' },
    ],
  })
  const tooDeep = await drawn({ ...SHOP_TREEMAP, depth: 1 })
  const empty = await drawn({ ...SHOP_TREEMAP, root: 'lib' })
  const measure = await drawn({ ...SHOP_TREEMAP, measure: 'bytes' })
  const leftOut = await drawn({ ...SHOP_TREEMAP, leaveOut: ['src/lock.json'] })

  // Assert
  assert.deepEqual(outside.split('\n- ').slice(1), [
    '“sizes” parts[0].part: “src/basket” is no folder and no file the map measures below “src”.',
    '“sizes” parts[1].path: “src/pages/profile.tsx” does not lie in “src/checkout”; cite a line of the part itself.',
  ])
  assert.match(
    tooDeep,
    /parts\[1\]\.part: “src\/pages\/profile\.tsx” has no cell at depth 1; raise depth, or name the folder that holds it\./,
  )
  assert.match(
    empty,
    /root: “lib” holds no file of the source index \(includedSources\)/,
  )
  assert.match(measure, /measure: must be “lines” or “files”\./)
  assert.match(leftOut, /leaveOut\[0\]: “src\/lock\.json” holds no file below/)
})

// Value: protects=the reader of a large folder: the smallest parts are counted together and what the chat describes always has a cell; fails_when=hundreds of cells are drawn, the rest is lost from the sum or named nowhere, or a described part is swallowed by it; why_new=the list only counted what had no cell; seam=a folder of 40 files
test('a Treemap of a folder with many files draws the largest and the described ones, and names the rest with its sizes behind one line', async () => {
  // Arrange: 40 files of 41 down to 2 lines.
  const sources = Object.fromEntries(
    Array.from({ length: 40 }, (_nothing, index) => [
      `app/main/f${index + 1}.ts`,
      Array.from({ length: 41 - index }, () => 'line of code'),
    ]),
  )
  const { leaveOut: _leaveOut, ...whole } = SHOP_TREEMAP
  const record = {
    ...whole,
    root: 'app/main/',
    depth: 1,
    parts: [
      {
        part: 'app/main/f40.ts',
        text: 'The smallest.',
        path: 'app/main/f40.ts',
        line: 1,
        has: 'line of code',
      },
    ],
  }

  // Act
  const [folder] = foldersOf(await drawn(record, { sources }))

  // Assert: 41 to 28 are 483 lines, the last has 2, and the 25 between 27 and 3 have 375.
  assert.equal(folder?.[0], 'app/main/ 860 lines in 40 files')
  assert.equal(folder?.length, 1 + 15 + 1)
  assert.equal(folder?.[1], '1 f1.ts 41 lines, 5%')
  assert.equal(folder?.[14], '14 f14.ts 28 lines, 3%')
  assert.equal(folder?.[15], '15 f40.ts 2 lines, under 1%')
  assert.match(
    folder?.[16] ?? '',
    /^… 25 smaller f15\.ts 27 · f16\.ts 26 · .* · f39\.ts 3 375 lines, 44%$/,
  )
})

// Value: protects=the reader who only asks how large the parts are; fails_when=a Treemap without a described part is refused, or drawn with an empty list of them; why_new=a description of one to six parts was demanded; seam=the invented shop
test('a Treemap needs no described part', async () => {
  // Arrange
  const { parts: _parts, ...record } = SHOP_TREEMAP

  // Act
  const html = await drawn(record)

  // Assert
  assert.equal(foldersOf(html)[0]?.[0], 'src/ 169 lines in 9 files')
  assert.doesNotMatch(html, /<ul class="xc-named">/)
})
