import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'

import {
  moduleStatementsOf,
  renderWikiPages,
} from '../../skills/codebook/render-wiki.mjs'

/**
 * Writes the given files into a project folder and answers a Wiki manifest whose pages cite the given files at line 1.
 * Called by every test of the renderer's workspace-import check.
 * @param root - The project folder.
 * @param files - File text by relative path; every one is an included source.
 * @param pages - Each page's path, article text (one paragraph) and cited files.
 * @returns The manifest, as an agent writes it into a candidate.
 * @example await manifestOf(root, { 'a.ts': 'export const a = 1\n' }, [{ path: 'index.html', text: 'A.', cites: ['a.ts'] }])
 */
async function manifestOf(root, files, pages) {
  for (const [path, text] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true })
    await writeFile(join(root, path), text)
  }
  return {
    schemaVersion: 1,
    readerVersion: 2,
    repositoryRoot: root,
    assets: [],
    generated: { revision: 'abcdef1', at: '2026-11-12' },
    includedSources: Object.entries(files).map(([path, text]) => ({
      path,
      sha256: createHash('sha256').update(text).digest('hex'),
    })),
    pages: pages.map(({ path, text, cites }) => ({
      path,
      title: path,
      section: 'Guide',
      contentHtml: `<h2 id="flow">${path}</h2><p>${text}</p>`,
      sources: cites.map((cited) => ({ path: cited, line: 1 })),
      outline: [{ id: 'flow', label: path }],
    })),
  }
}

/**
 * Renders a manifest and tells whether the renderer accepted it.
 * Called by the tests below to compare the accepted and the refused case.
 * @param manifest - The manifest to render.
 * @param root - The project folder.
 * @returns `rendered`, or the refusal's message.
 * @example await outcomeOf(manifest, root) // => 'rendered'
 */
async function outcomeOf(manifest, root) {
  return renderWikiPages(manifest, {
    projectRoot: root,
    outputDirectory: join(root, '.codebook/wiki'),
  }).then(
    () => 'rendered',
    (error) => error.message,
  )
}

/**
 * Runs a test body in a fresh real project folder and removes it afterwards.
 * Called by every test below.
 * @param body - The test body, given the folder.
 * @example await inProject(async (root) => {})
 */
async function inProject(body) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), 'codebook-render-workspace-')),
  )
  try {
    return await body(root)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

/** A workspace of a shared package, an app and an API, both of which import `localDay` from the shared package. */
const WORKSPACE = {
  'packages/shared/package.json': '{ "name": "@acme/shared" }\n',
  'packages/shared/src/day.ts':
    'export function localDay(at: string): string {\n  return at.slice(0, 10)\n}\nexport const DAY_MAX = 7\nexport type Day = string\n',
  'apps/app/package.json': '{ "name": "@acme/app" }\n',
  'apps/app/src/today.ts':
    "import { localDay } from '@acme/shared'\nexport const today = (now: string): string => localDay(now)\n",
  'apps/api/package.json': '{ "name": "@acme/api" }\n',
  'apps/api/src/router.ts':
    "import { localDay as dayOf } from '@acme/shared/day'\nexport const route = (at: string): string => dayOf(at)\n",
}

/** The overview page, about the shared package: it owes no sentence, as the shared package imports no other workspace package. */
const SHARED_PAGE = {
  path: 'index.html',
  text: 'The shared package turns a timestamp into its calendar day.',
  cites: ['packages/shared/src/day.ts'],
}

// Value: protects=a learner reading a workspace Wiki's app pages: Cycle 0118 found P08 Wikis in both hosts whose Expo app and Hono API pages never said that their code imports the shared package or what they take from it; fails_when=the renderer publishes app and API pages that never name the shared package and an imported function, or the refusal does not name the package, the imported names and the pages to extend; why_new=Cycle 0118 (H1 E1 and E2, step 2); seam=none (the real renderer); no_claim=that the sentence the agent then writes explains the use well
test('a workspace Wiki whose app and API pages never say what they import from the shared package is refused, naming each package', async () => {
  await inProject(async (root) => {
    // Arrange
    const manifest = await manifestOf(root, WORKSPACE, [
      SHARED_PAGE,
      {
        path: 'app.html',
        text: 'The app shows the day the clock is in.',
        cites: ['apps/app/src/today.ts'],
      },
      {
        path: 'api.html',
        text: 'The API answers with the day a tap was made.',
        cites: ['apps/api/src/router.ts'],
      },
    ])

    // Act
    const outcome = await outcomeOf(manifest, root)

    // Assert
    assert.equal(
      outcome,
      'apps/app imports @acme/shared (localDay), but none of its pages (app.html) names @acme/shared or packages/shared together with a function or schema that a file the page cites imports from it: on one of those pages, say what apps/app uses from @acme/shared and for what, naming that function or schema and citing a file that imports it. apps/api imports @acme/shared (localDay), but none of its pages (api.html) names @acme/shared or packages/shared together with a function or schema that a file the page cites imports from it: on one of those pages, say what apps/api uses from @acme/shared and for what, naming that function or schema and citing a file that imports it.',
    )
  })
})

// Value: protects=the Wiki that does explain the connection: an app page naming the shared package and the function it imports, and an API page naming the package's folder and the function it imports under another local name; fails_when=the renderer refuses such a Wiki, or reads a subpath import (`@acme/shared/day`) or an `as` rename as no import; why_new=Cycle 0118 (H1 E1 and E2, step 2); seam=none (the real renderer); no_claim=that the agent's sentence is true
test('a workspace Wiki whose app and API pages name the shared package and a function they import from it is published', async () => {
  await inProject(async (root) => {
    // Arrange
    const manifest = await manifestOf(root, WORKSPACE, [
      SHARED_PAGE,
      {
        path: 'app.html',
        text: 'The app imports localDay from @acme/shared to show the day the clock is in.',
        cites: ['apps/app/src/today.ts'],
      },
      {
        path: 'api.html',
        text: 'The API takes localDay from packages/shared to answer with the day a tap was made.',
        cites: ['apps/api/src/router.ts'],
      },
    ])

    // Act
    const outcome = await outcomeOf(manifest, root)

    // Assert
    assert.equal(outcome, 'rendered')
  })
})

// Value: protects=the rule's reading of "a function or schema": a type-only import (`import type`, an inline `type` entry) and a constant written in capitals are no use a sentence can explain, so an app importing only those owes no sentence; fails_when=an app that imports only a type and a constant is refused; why_new=Cycle 0118 (H1 E2 step 2 named only DAY_ROWS_MAX-style constants); seam=none (the real renderer); no_claim=that every constant the rule ignores is unimportant
test('an app that imports only types and a constant in capitals from the shared package owes no sentence about it', async () => {
  await inProject(async (root) => {
    // Arrange
    const manifest = await manifestOf(
      root,
      {
        ...WORKSPACE,
        'apps/app/src/today.ts':
          "import type { Day } from '@acme/shared'\nimport { DAY_MAX, type Day as Shown } from '@acme/shared'\nexport const limit = (day: Day): Shown => (DAY_MAX > 0 ? day : day)\n",
      },
      [
        SHARED_PAGE,
        {
          path: 'app.html',
          text: 'The app limits the days it shows.',
          cites: ['apps/app/src/today.ts'],
        },
        {
          path: 'api.html',
          text: 'The API uses localDay from @acme/shared for the day of a tap.',
          cites: ['apps/api/src/router.ts'],
        },
      ],
    )

    // Act
    const outcome = await outcomeOf(manifest, root)

    // Assert
    assert.equal(outcome, 'rendered')
  })
})

// Value: protects=the same reading from the other side: naming a constant in capitals is not naming a function or schema the app uses; fails_when=an app page that names only DAY_MAX passes for an app that also imports the function localDay; why_new=Cycle 0118 (H1 E2 step 2 named only DAY_ROWS_MAX-style constants); seam=none (the real renderer); no_claim=that a page naming the function explains it well
test('an app page that names only a constant in capitals from the shared package does not satisfy the rule', async () => {
  await inProject(async (root) => {
    // Arrange
    const manifest = await manifestOf(
      root,
      {
        ...WORKSPACE,
        'apps/app/src/today.ts':
          "import { localDay, DAY_MAX } from '@acme/shared'\nexport const today = (now: string): string => (DAY_MAX > 0 ? localDay(now) : now)\n",
      },
      [
        SHARED_PAGE,
        {
          path: 'app.html',
          text: 'The app reads DAY_MAX from @acme/shared.',
          cites: ['apps/app/src/today.ts'],
        },
        {
          path: 'api.html',
          text: 'The API uses localDay from @acme/shared for the day of a tap.',
          cites: ['apps/api/src/router.ts'],
        },
      ],
    )

    // Act
    const outcome = await outcomeOf(manifest, root)

    // Assert
    assert.equal(
      outcome,
      'apps/app imports @acme/shared (localDay), but none of its pages (app.html) names @acme/shared or packages/shared together with a function or schema that a file the page cites imports from it: on one of those pages, say what apps/app uses from @acme/shared and for what, naming that function or schema and citing a file that imports it.',
    )
  })
})

// Value: protects=the tie between the sentence and its evidence: the imported function must come from a file the page itself cites, so a page cannot name a function that only another page's files import; fails_when=a page that cites no importing file passes by naming the package and the function; why_new=Cycle 0118 (H1 step 2 asks for a name "that the part's cited source imports"); seam=none (the real renderer); no_claim=that the citation points at the import line
test('an app page that names the shared function without citing a file that imports it does not satisfy the rule', async () => {
  await inProject(async (root) => {
    // Arrange
    const manifest = await manifestOf(
      root,
      {
        ...WORKSPACE,
        'apps/app/src/clock.ts':
          'export const tick = (now: number): number => now + 1000\n',
      },
      [
        SHARED_PAGE,
        {
          path: 'app.html',
          text: 'The app ticks its clock, and its day comes from localDay of @acme/shared.',
          cites: ['apps/app/src/clock.ts'],
        },
        {
          path: 'app-today.html',
          text: 'The today view shows the day the clock is in.',
          cites: ['apps/app/src/today.ts'],
        },
        {
          path: 'api.html',
          text: 'The API uses localDay from @acme/shared for the day of a tap.',
          cites: ['apps/api/src/router.ts'],
        },
      ],
    )

    // Act
    const outcome = await outcomeOf(manifest, root)

    // Assert
    assert.equal(
      outcome,
      'apps/app imports @acme/shared (localDay), but none of its pages (app.html, app-today.html) names @acme/shared or packages/shared together with a function or schema that a file the page cites imports from it: on one of those pages, say what apps/app uses from @acme/shared and for what, naming that function or schema and citing a file that imports it.',
    )
  })
})

// Value: protects=Wikis whose pages are organized by flow rather than by package: a package without a page mostly about it owes no sentence, so the rule never asks for a package page the chapter plan does not have; fails_when=a Wiki with one mixed page over the app, the API and the shared package is refused for the app's and API's imports; why_new=Cycle 0118 (the rule applies to a package's own pages only); seam=none (the real renderer); no_claim=that a mixed page explains each package well
test('a workspace package without a page of its own owes no sentence about the packages it imports', async () => {
  await inProject(async (root) => {
    // Arrange
    const manifest = await manifestOf(root, WORKSPACE, [
      {
        path: 'index.html',
        text: 'A tap travels from the app to the API, and both turn timestamps into days.',
        cites: [
          'apps/app/src/today.ts',
          'apps/api/src/router.ts',
          'packages/shared/src/day.ts',
        ],
      },
    ])

    // Act
    const outcome = await outcomeOf(manifest, root)

    // Assert
    assert.equal(outcome, 'rendered')
  })
})

// Value: protects=the package name as a whole word: a page about another package whose name starts the same way (`@acme/shared-ui`, `packages/shared-legacy`) does not name the shared package; fails_when=such a page satisfies the rule for @acme/shared; why_new=Cycle 0118 (word boundaries of the new check); seam=none (the real renderer); no_claim=that the rule tells two packages apart by meaning
test('a page that names only a longer package name starting like the shared one does not name the shared package', async () => {
  await inProject(async (root) => {
    // Arrange
    const manifest = await manifestOf(root, WORKSPACE, [
      SHARED_PAGE,
      {
        path: 'app.html',
        text: 'The app calls localDay, unlike @acme/shared-ui and packages/shared-legacy.',
        cites: ['apps/app/src/today.ts'],
      },
      {
        path: 'api.html',
        text: 'The API uses localDay from @acme/shared for the day of a tap.',
        cites: ['apps/api/src/router.ts'],
      },
    ])

    // Act
    const outcome = await outcomeOf(manifest, root)

    // Assert
    assert.equal(
      outcome,
      'apps/app imports @acme/shared (localDay), but none of its pages (app.html) names @acme/shared or packages/shared together with a function or schema that a file the page cites imports from it: on one of those pages, say what apps/app uses from @acme/shared and for what, naming that function or schema and citing a file that imports it.',
    )
  })
})

/** The API page of {@link WORKSPACE} written as the rule asks, for tests about the app's side only. */
const API_PAGE = {
  path: 'api.html',
  text: 'The API uses localDay from @acme/shared for the day of a tap.',
  cites: ['apps/api/src/router.ts'],
}

// Value: protects=Wikis of real monorepos: imports made only by a package's tests, mocks or fixtures (test helpers such as createKey or sleep, codemod input files) say how the package is tested, not what its code uses; fails_when=the renderer asks for a sentence about an import that only a test file or a fixture makes; why_new=Cycle 0118 review round (the P02 TanStack/query Wiki of Cycle 0115 drew 57 shortfalls, 24 of them from tests and fixtures); seam=none (the real renderer); no_claim=that every test folder name of every repository is recognized
test('an app whose only imports from the shared package are in its tests and fixtures owes no sentence about it', async () => {
  await inProject(async (root) => {
    // Arrange
    const manifest = await manifestOf(
      root,
      {
        ...WORKSPACE,
        'apps/app/src/today.ts':
          'export const today = (now: string): string => now.slice(0, 10)\n',
        'apps/app/src/today.test.ts':
          "import { localDay } from '@acme/shared'\nexport const sameDay = (now: string): boolean => localDay(now) === now.slice(0, 10)\n",
        'apps/app/__fixtures__/day.ts':
          "import { localDay } from '@acme/shared'\nexport const fixedDay = localDay('2026-11-12T00:00:00Z')\n",
      },
      [
        SHARED_PAGE,
        {
          path: 'app.html',
          text: 'The app cuts a timestamp to its day, and its tests compare that day with another.',
          cites: [
            'apps/app/src/today.ts',
            'apps/app/src/today.test.ts',
            'apps/app/__fixtures__/day.ts',
          ],
        },
        API_PAGE,
      ],
    )

    // Act
    const outcome = await outcomeOf(manifest, root)

    // Assert
    assert.equal(outcome, 'rendered')
  })
})

// Value: protects=a file the Wiki explicitly leaves unexplained (a coverage exception with its reason): it owes no depth and no sentence about its imports either; fails_when=the renderer asks a page to explain what an excepted file imports, which no page needs to cite; why_new=Cycle 0118 review round (the import rule read every included code file); seam=none (the real renderer); no_claim=that the exception's reason is a good one
test('a code file covered by a coverage exception owes no sentence about what it imports', async () => {
  await inProject(async (root) => {
    // Arrange
    const manifest = await manifestOf(
      root,
      {
        ...WORKSPACE,
        'apps/app/src/today.ts':
          'export const today = (now: string): string => now.slice(0, 10)\n',
        'apps/app/src/generated.ts':
          "import { localDay } from '@acme/shared'\nexport const generatedDay = localDay('2026-11-12T00:00:00Z')\n",
      },
      [
        SHARED_PAGE,
        {
          path: 'app.html',
          text: 'The app cuts a timestamp to its day.',
          cites: ['apps/app/src/today.ts'],
        },
        API_PAGE,
      ],
    )
    manifest.coverageExceptions = [
      { path: 'apps/app/src/generated.ts', reason: 'Generated at build time.' },
    ]

    // Act
    const outcome = await outcomeOf(manifest, root)

    // Assert
    assert.equal(outcome, 'rendered')
  })
})

// Value: protects=publishing at all: the import reader must not stall on a long run of spaces or line breaks after `import` (aligned or generated code); fails_when=reading such a file takes seconds (the first version took about 11 s for 4,000 spaces and over 2 min for 40,000); why_new=Cycle 0118 review round (catastrophic backtracking in the import pattern); seam=none (the real renderer); no_claim=a bound for every pathological text
test('a code file with a long run of spaces after import is read in well under a second', async () => {
  await inProject(async (root) => {
    // Arrange
    const manifest = await manifestOf(
      root,
      {
        ...WORKSPACE,
        'apps/app/src/padded.ts': `import${' '.repeat(6000)}x\nexport const padded = 1\n`,
      },
      [
        SHARED_PAGE,
        {
          path: 'app.html',
          text: 'The app imports localDay from @acme/shared to show the day the clock is in.',
          cites: ['apps/app/src/today.ts', 'apps/app/src/padded.ts'],
        },
        API_PAGE,
      ],
    )
    const started = performance.now()

    // Act
    const outcome = await outcomeOf(manifest, root)

    // Assert
    assert.equal(outcome, 'rendered')
    // gstack-timing-ok: the bound separates a linear read (under 10 ms here) from catastrophic backtracking (11 s for 4,000 spaces before the fix); 2,000 ms leaves a 200-fold margin for a loaded runner.
    assert.ok(performance.now() - started < 2000)
  })
})

// Value: protects=the forms real code imports in: a statement across lines with comments inside the braces, a default import beside named ones, an `export … from` re-export, and no commented-out import; fails_when=a formatted multi-line import or a re-export goes unread, or a commented-out import is counted, so the refusal names the wrong functions; why_new=Cycle 0118 review round (comments inside braces hid a statement, a commented-out import counted); seam=none (the real renderer); no_claim=that every JavaScript syntax is parsed
test('an import across lines with comments, a default import and a re-export are read, and a commented-out import is not', async () => {
  await inProject(async (root) => {
    // Arrange
    const manifest = await manifestOf(
      root,
      {
        ...WORKSPACE,
        'apps/app/src/today.ts': [
          'import Day, {',
          '  // the day of a timestamp',
          '  localDay,',
          '  /* the window of a day */ dayBounds as bounds,',
          "} from '@acme/shared'",
          "export { weekOf } from '@acme/shared/week'",
          "// import { removedHelper } from '@acme/shared'",
          'export const today = (now: string): Day => localDay(now)',
          'export const window = bounds',
          '',
        ].join('\n'),
      },
      [
        SHARED_PAGE,
        {
          path: 'app.html',
          text: 'The app shows the day the clock is in.',
          cites: ['apps/app/src/today.ts'],
        },
        API_PAGE,
      ],
    )

    // Act
    const outcome = await outcomeOf(manifest, root)

    // Assert
    assert.equal(
      outcome,
      'apps/app imports @acme/shared (localDay, dayBounds, weekOf), but none of its pages (app.html) names @acme/shared or packages/shared together with a function or schema that a file the page cites imports from it: on one of those pages, say what apps/app uses from @acme/shared and for what, naming that function or schema and citing a file that imports it.',
    )
  })
})

// Value: protects=pages about a package imported whole (`import * as shared` or a default import): its local name is the importer's own choice, so naming the package on a page that cites the importing file is enough; fails_when=such a page is refused for not writing the local alias; why_new=Cycle 0118 review round (a default import was matched by its alias); seam=none (the real renderer); no_claim=that the page says what the namespace is used for
test('an app page that names a package the app imports whole, citing the importing file, satisfies the rule', async () => {
  await inProject(async (root) => {
    // Arrange
    const manifest = await manifestOf(
      root,
      {
        ...WORKSPACE,
        'apps/app/src/today.ts':
          "import * as shared from '@acme/shared'\nexport const today = (now: string): string => shared.localDay(now)\n",
      },
      [
        SHARED_PAGE,
        {
          path: 'app.html',
          text: 'The app turns the clock into a day through @acme/shared.',
          cites: ['apps/app/src/today.ts'],
        },
        API_PAGE,
      ],
    )

    // Act
    const outcome = await outcomeOf(manifest, root)

    // Assert
    assert.equal(outcome, 'rendered')
  })
})

// Value: protects=pages that write a call through its module, as in shared.localDay(): the function is named even after a dot; fails_when=such a page is refused for not naming localDay; why_new=Cycle 0118 review round (the mention check treated a leading dot as part of a longer name); seam=none (the real renderer); no_claim=that the dotted name is the imported one
test('an app page that writes the imported function after a module name and a dot names it', async () => {
  await inProject(async (root) => {
    // Arrange
    const manifest = await manifestOf(root, WORKSPACE, [
      SHARED_PAGE,
      {
        path: 'app.html',
        text: 'The app calls shared.localDay() of @acme/shared to show the day the clock is in.',
        cites: ['apps/app/src/today.ts'],
      },
      API_PAGE,
    ])

    // Act
    const outcome = await outcomeOf(manifest, root)

    // Assert
    assert.equal(outcome, 'rendered')
  })
})

// Value: protects=type-only imports written after an `export { … }` that has no `from`: they import nothing that runs and owe no sentence; fails_when=the earlier statement makes the type-only import read as a value import and the app is refused; why_new=Cycle 0118 review round (the type-only flag was read from the wrong statement); seam=none (the real renderer); no_claim=that every placement of `type` is recognized
test('a type-only import after an export list without from owes no sentence', async () => {
  await inProject(async (root) => {
    // Arrange
    const manifest = await manifestOf(
      root,
      {
        ...WORKSPACE,
        'apps/app/src/today.ts':
          "const local = (now: string): Day => now.slice(0, 10)\nexport { local }\nimport type { Day } from '@acme/shared'\n",
      },
      [
        SHARED_PAGE,
        {
          path: 'app.html',
          text: 'The app cuts a timestamp to its day.',
          cites: ['apps/app/src/today.ts'],
        },
        API_PAGE,
      ],
    )

    // Act
    const outcome = await outcomeOf(manifest, root)

    // Assert
    assert.equal(outcome, 'rendered')
  })
})

// Value: protects=code that holds import text inside a string (a generator's template, a code sample in a docs string): such text imports nothing; fails_when=an import written inside a string literal makes the app owe a sentence about the shared package; why_new=Cycle 0118 review round (CodeRabbit: strings were read as imports); seam=none (the real renderer); no_claim=that every string form (a template literal with nested backticks) is recognized
test('import text inside a string literal owes no sentence', async () => {
  await inProject(async (root) => {
    // Arrange
    const manifest = await manifestOf(
      root,
      {
        ...WORKSPACE,
        'apps/app/src/today.ts':
          'export const sample = "import { localDay } from \'@acme/shared\'"\nexport const today = (now: string): string => now.slice(0, 10)\n',
      },
      [
        SHARED_PAGE,
        {
          path: 'app.html',
          text: 'The app cuts a timestamp to its day and keeps a sample line of code.',
          cites: ['apps/app/src/today.ts'],
        },
        API_PAGE,
      ],
    )

    // Act
    const outcome = await outcomeOf(manifest, root)

    // Assert
    assert.equal(outcome, 'rendered')
  })
})

// Value: protects=packages that reach another workspace package by a CommonJS require or by a relative path into its folder: both are imports the pages must explain; fails_when=the renderer publishes app pages that never say what the app takes from the shared package because the app requires it or imports it by a relative path; why_new=Cycle 0118 review round (CodeRabbit: require and relative cross-package imports went unread); seam=none (the real renderer); no_claim=that a dynamic require or an alias from a bundler configuration is read
test('a require and a relative import into the shared package each owe a sentence', async () => {
  await inProject(async (root) => {
    // Arrange
    const manifest = await manifestOf(
      root,
      {
        ...WORKSPACE,
        'apps/app/src/today.ts':
          "const { localDay: dayOf } = require('@acme/shared')\nexport const today = (now: string): string => dayOf(now)\n",
        'apps/api/src/router.ts':
          "import { dayBounds } from '../../../packages/shared/src/day'\nexport const route = (at: string): string => dayBounds(at)\n",
      },
      [
        SHARED_PAGE,
        {
          path: 'app.html',
          text: 'The app shows the day the clock is in.',
          cites: ['apps/app/src/today.ts'],
        },
        {
          path: 'api.html',
          text: 'The API answers with the window of a day.',
          cites: ['apps/api/src/router.ts'],
        },
      ],
    )

    // Act
    const outcome = await outcomeOf(manifest, root)

    // Assert
    assert.equal(
      outcome,
      'apps/app imports @acme/shared (localDay), but none of its pages (app.html) names @acme/shared or packages/shared together with a function or schema that a file the page cites imports from it: on one of those pages, say what apps/app uses from @acme/shared and for what, naming that function or schema and citing a file that imports it. apps/api imports @acme/shared (dayBounds), but none of its pages (api.html) names @acme/shared or packages/shared together with a function or schema that a file the page cites imports from it: on one of those pages, say what apps/api uses from @acme/shared and for what, naming that function or schema and citing a file that imports it.',
    )
  })
})

// Value: protects=the statement the rule asks for: the package and the function it gives must stand in one paragraph, list item or table cell, not in unrelated sentences or in a pasted code block; fails_when=a page that names the package in one paragraph and the function in another, or only inside a <pre> import line, satisfies the rule; why_new=Cycle 0118 review round (CodeRabbit: unrelated mentions were accepted; a code sample satisfied the rule); seam=none (the real renderer); no_claim=that the paragraph explains the use well
test('an app page that names the package and the function only in separate paragraphs or in a code block does not satisfy the rule', async () => {
  await inProject(async (root) => {
    // Arrange
    const manifest = await manifestOf(root, WORKSPACE, [
      SHARED_PAGE,
      {
        path: 'app.html',
        text: 'The app depends on @acme/shared.</p><p>Elsewhere it calls localDay.</p><pre>import { localDay } from &#39;@acme/shared&#39;</pre><p>The clock ticks every second.',
        cites: ['apps/app/src/today.ts'],
      },
      API_PAGE,
    ])

    // Act
    const outcome = await outcomeOf(manifest, root)

    // Assert
    assert.equal(
      outcome,
      'apps/app imports @acme/shared (localDay), but none of its pages (app.html) names @acme/shared or packages/shared together with a function or schema that a file the page cites imports from it: on one of those pages, say what apps/app uses from @acme/shared and for what, naming that function or schema and citing a file that imports it.',
    )
  })
})

// Value: protects=publishing a repository whose package.json files are broken or nameless: an unreadable package.json or one without a name is no workspace package, and a single named package is no workspace, so no import sentence is owed; fails_when=the renderer throws on the malformed JSON instead of refusing or publishing by the rules, or treats one named package plus unnamed folders as a workspace and refuses the app and API pages; why_new=no existing test has a package.json that is invalid, nameless or alone; seam=none (the real renderer); no_claim=that the Wiki explains the folders' relation
test('a repository whose other package.json files are invalid or nameless has no workspace and publishes without an import sentence', async () => {
  await inProject(async (root) => {
    // Arrange
    const manifest = await manifestOf(
      root,
      {
        ...WORKSPACE,
        'apps/app/package.json': '{ "name": ',
        'apps/api/package.json': '{ "private": true }\n',
      },
      [
        SHARED_PAGE,
        {
          path: 'app.html',
          text: 'The app shows the day the clock is in.',
          cites: ['apps/app/src/today.ts'],
        },
        {
          path: 'api.html',
          text: 'The API answers with the day a tap was made.',
          cites: ['apps/api/src/router.ts'],
        },
      ],
    )

    // Act
    const outcome = await outcomeOf(manifest, root)

    // Assert
    assert.equal(outcome, 'rendered')
  })
})

// Value: protects=a refusal a learner and the editor AI can act on: it names at most three imported functions and at most three pages, and for a package imported whole it names no function and no parentheses; fails_when=the cap is dropped (a long list of every import floods the refusal), the page list is not capped, or a whole-module import prints an empty "()" or "undefined"; why_new=existing refusals name one or two names and pages, and none a whole-module import; seam=none (the real renderer); no_claim=that the first three names are the most important ones
test('a refusal names at most three imported functions and three pages, and no function for a package imported whole', async () => {
  await inProject(async (root) => {
    // Arrange
    const manifest = await manifestOf(
      root,
      {
        ...WORKSPACE,
        'apps/app/src/today.ts':
          "import { localDay, dayBounds, weekOf, monthOf } from '@acme/shared'\nexport const today = [localDay, dayBounds, weekOf, monthOf]\n",
        'apps/api/src/router.ts':
          "import * as shared from '@acme/shared'\nexport const route = shared\n",
      },
      [
        SHARED_PAGE,
        ...['a', 'b', 'c', 'd'].map((letter) => ({
          path: `app-${letter}.html`,
          text: `The app shows part ${letter} of the day.`,
          cites: ['apps/app/src/today.ts'],
        })),
        {
          path: 'api.html',
          text: 'The API answers with the day a tap was made.',
          cites: ['apps/api/src/router.ts'],
        },
      ],
    )

    // Act
    const outcome = await outcomeOf(manifest, root)

    // Assert
    assert.equal(
      outcome,
      'apps/app imports @acme/shared (localDay, dayBounds, weekOf), but none of its pages (app-a.html, app-b.html, app-c.html) names @acme/shared or packages/shared together with a function or schema that a file the page cites imports from it: on one of those pages, say what apps/app uses from @acme/shared and for what, naming that function or schema and citing a file that imports it. apps/api imports @acme/shared, but none of its pages (api.html) names @acme/shared or packages/shared together with a function or schema that a file the page cites imports from it: on one of those pages, say what apps/api uses from @acme/shared and for what, naming that function or schema and citing a file that imports it.',
    )
  })
})

// Value: protects=one refusal for everything the Wiki lacks: a Wiki that is both too shallow and silent about the app's import is refused once, with the depth sentences first and the workspace sentence after them; fails_when=the workspace rule is skipped when the depth rules already fail, or the two refusals come in separate passes or in the other order; why_new=every other test here meets only the workspace rule (the repositories have fewer than 12 code files); seam=none (the real renderer); no_claim=the wording of the depth sentences
test('a Wiki too shallow and silent about an import is refused once, with the depth sentences before the workspace sentence', async () => {
  await inProject(async (root) => {
    // Arrange
    const filler = Object.fromEntries(
      Array.from({ length: 12 }, (_, index) => [
        `packages/shared/src/extra${index}.ts`,
        `export const extra${index} = ${index}\n`,
      ]),
    )
    const manifest = await manifestOf(root, { ...WORKSPACE, ...filler }, [
      { ...SHARED_PAGE, cites: [...SHARED_PAGE.cites, ...Object.keys(filler)] },
      {
        path: 'app.html',
        text: 'The app shows the day the clock is in.',
        cites: ['apps/app/src/today.ts'],
      },
      API_PAGE,
    ])

    // Act
    const outcome = await outcomeOf(manifest, root)

    // Assert
    const workspaceAt = outcome.indexOf(
      'apps/app imports @acme/shared (localDay), but none of',
    )
    const depthAt = outcome.indexOf('fewer than 1200 characters')
    assert.ok(depthAt >= 0, outcome)
    assert.ok(workspaceAt > depthAt, outcome)
    assert.equal(outcome.includes('apps/api imports'), false)
  })
})

// Value: protects=publishing a repository whose code holds a line of many unclosable quotes (an escaped-quote pattern, generated data): reading it stays linear; fails_when=the string scanner retries from every quote of the line and the render stalls (0.5 s for 20,000 escaped pairs, quadratic, before the fix); why_new=Cycle 0118 /ship Codex structured review (P1); seam=none (the real renderer); no_claim=a bound for every pathological text
test('a code file with a line of 60,000 escaped quotes is read in well under a second', async () => {
  await inProject(async (root) => {
    // Arrange
    const manifest = await manifestOf(
      root,
      {
        ...WORKSPACE,
        'apps/app/src/quotes.ts': `export const quotes = /${'\\"'.repeat(60000)}/\n`,
      },
      [
        SHARED_PAGE,
        {
          path: 'app.html',
          text: 'The app imports localDay from @acme/shared to show the day the clock is in.',
          cites: ['apps/app/src/today.ts', 'apps/app/src/quotes.ts'],
        },
        API_PAGE,
      ],
    )
    const started = performance.now()

    // Act
    const outcome = await outcomeOf(manifest, root)

    // Assert
    assert.equal(outcome, 'rendered')
    // gstack-timing-ok: the bound separates a linear scan (milliseconds) from the quadratic one (several seconds for 60,000 pairs before the fix); 2,000 ms leaves a wide margin for a loaded runner.
    assert.ok(performance.now() - started < 2000)
  })
})

// Value: protects=imports written after a regular-expression literal that holds `/*` (such as /[/*]/): the pattern opens no comment, so the import still owes its sentence; fails_when=the pattern blanks the rest of the file and a Wiki that never explains the import is published; why_new=Cycle 0118 /ship review (Codex P2, batched specialist); seam=none (the real renderer); no_claim=that every regular-expression literal position is recognised
test('an import after a regular-expression literal holding /* still owes a sentence', async () => {
  await inProject(async (root) => {
    // Arrange
    const manifest = await manifestOf(
      root,
      {
        ...WORKSPACE,
        'apps/app/src/today.ts':
          "const punctuation = /[/*]/\nimport { localDay } from '@acme/shared'\nexport const today = (now: string): string => localDay(now.replace(punctuation, ''))\n",
      },
      [
        SHARED_PAGE,
        {
          path: 'app.html',
          text: 'The app shows the day the clock is in.',
          cites: ['apps/app/src/today.ts'],
        },
        API_PAGE,
      ],
    )

    // Act
    const outcome = await outcomeOf(manifest, root)

    // Assert
    assert.equal(
      outcome,
      'apps/app imports @acme/shared (localDay), but none of its pages (app.html) names @acme/shared or packages/shared together with a function or schema that a file the page cites imports from it: on one of those pages, say what apps/app uses from @acme/shared and for what, naming that function or schema and citing a file that imports it.',
    )
  })
})

// Value: protects=packages that require another workspace package by its folder (require('../../../packages/shared')) or take its default export as { default as x }: both are imports of that package; fails_when=the folder path or the default entry is read as no import and the Wiki publishes without naming the package; why_new=Cycle 0118 /ship Codex structured review (P2); seam=none (the real renderer); no_claim=that bundler aliases or tsconfig paths are resolved
test('a require of a package folder and a default entry in braces each owe a sentence', async () => {
  await inProject(async (root) => {
    // Arrange
    const manifest = await manifestOf(
      root,
      {
        ...WORKSPACE,
        'apps/app/src/today.ts':
          "const shared = require('../../../packages/shared')\nexport const today = (now: string): string => shared.localDay(now)\n",
        'apps/api/src/router.ts':
          "import { default as dayOf } from '@acme/shared'\nexport const route = (at: string): string => dayOf(at)\n",
      },
      [
        SHARED_PAGE,
        {
          path: 'app.html',
          text: 'The app shows the day the clock is in.',
          cites: ['apps/app/src/today.ts'],
        },
        {
          path: 'api.html',
          text: 'The API answers with the day of a tap.',
          cites: ['apps/api/src/router.ts'],
        },
      ],
    )

    // Act
    const outcome = await outcomeOf(manifest, root)

    // Assert
    assert.equal(
      outcome,
      'apps/app imports @acme/shared, but none of its pages (app.html) names @acme/shared or packages/shared together with a function or schema that a file the page cites imports from it: on one of those pages, say what apps/app uses from @acme/shared and for what, naming that function or schema and citing a file that imports it. apps/api imports @acme/shared, but none of its pages (api.html) names @acme/shared or packages/shared together with a function or schema that a file the page cites imports from it: on one of those pages, say what apps/api uses from @acme/shared and for what, naming that function or schema and citing a file that imports it.',
    )
  })
})

// Value: protects=an explanation written across a line break inside one paragraph: <br> keeps the paragraph whole, so the package and the function still stand together; fails_when=a <br> splits the paragraph and a correct Wiki is refused; why_new=Cycle 0118 /ship Codex structured review (P2); seam=none (the real renderer); no_claim=that other inline breaks are kept
test('an app page whose one paragraph names the function and the package across a line break satisfies the rule', async () => {
  await inProject(async (root) => {
    // Arrange
    const manifest = await manifestOf(root, WORKSPACE, [
      SHARED_PAGE,
      {
        path: 'app.html',
        text: 'The app uses <code>localDay</code><br>from <code>@acme/shared</code> to show the day the clock is in.',
        cites: ['apps/app/src/today.ts'],
      },
      API_PAGE,
    ])

    // Act
    const outcome = await outcomeOf(manifest, root)

    // Assert
    assert.equal(outcome, 'rendered')
  })
})

// Value: protects=packages whose package.json starts with a byte-order mark: the package still counts, so its imports still owe a sentence; fails_when=the mark makes the name unreadable, the package drops out and the rule silently turns off for it; why_new=Cycle 0118 /ship adversarial review; seam=none (the real renderer); no_claim=other encodings
test('a shared package whose package.json starts with a byte-order mark still counts as a workspace package', async () => {
  await inProject(async (root) => {
    // Arrange
    const manifest = await manifestOf(
      root,
      {
        ...WORKSPACE,
        'packages/shared/package.json': '\uFEFF{ "name": "@acme/shared" }\n',
      },
      [
        SHARED_PAGE,
        {
          path: 'app.html',
          text: 'The app shows the day the clock is in.',
          cites: ['apps/app/src/today.ts'],
        },
        API_PAGE,
      ],
    )

    // Act
    const outcome = await outcomeOf(manifest, root)

    // Assert
    assert.equal(
      outcome,
      'apps/app imports @acme/shared (localDay), but none of its pages (app.html) names @acme/shared or packages/shared together with a function or schema that a file the page cites imports from it: on one of those pages, say what apps/app uses from @acme/shared and for what, naming that function or schema and citing a file that imports it.',
    )
  })
})

// Value: protects=packages that keep a package.json inside a test or fixture folder: such a manifest is fixture data, so it never becomes a workspace package that owns files or turns an npm import into a workspace import; fails_when=a fixture manifest named like a dependency makes the app owe a sentence about it; why_new=Cycle 0118 /ship adversarial review; seam=none (the real renderer); no_claim=that example packages are told apart from real ones
test('a package.json inside a fixture folder is no workspace package', async () => {
  await inProject(async (root) => {
    // Arrange
    const manifest = await manifestOf(
      root,
      {
        ...WORKSPACE,
        'apps/app/__fixtures__/react/package.json': '{ "name": "react" }\n',
        'apps/app/src/view.ts':
          "import { useState } from 'react'\nexport const view = (): unknown => useState(0)\n",
      },
      [
        SHARED_PAGE,
        {
          path: 'app.html',
          text: 'The app imports localDay from @acme/shared to show the day the clock is in, and keeps a counter in state.',
          cites: ['apps/app/src/today.ts', 'apps/app/src/view.ts'],
        },
        API_PAGE,
      ],
    )

    // Act
    const outcome = await outcomeOf(manifest, root)

    // Assert
    assert.equal(outcome, 'rendered')
  })
})

// Value: protects=imports written after an arrow function that returns a regular-expression literal holding `/*` (() => /[/*]/): the pattern opens no comment, so the import still owes its sentence; fails_when=the arrow's pattern blanks the rest of the file and a Wiki that never explains the import is published; why_new=Cycle 0118 hosted CodeRabbit review of PR 305 (Major); seam=none (the real renderer); no_claim=that a pattern after a keyword such as typeof or case is recognised
test('an import after an arrow function that returns a regular-expression literal holding /* still owes a sentence', async () => {
  await inProject(async (root) => {
    // Arrange
    const manifest = await manifestOf(
      root,
      {
        ...WORKSPACE,
        'apps/app/src/today.ts':
          "const punctuation = (): RegExp => /[/*]/\nimport { localDay } from '@acme/shared'\nexport const today = (now: string): string => localDay(now.replace(punctuation(), ''))\n",
      },
      [
        SHARED_PAGE,
        {
          path: 'app.html',
          text: 'The app shows the day the clock is in.',
          cites: ['apps/app/src/today.ts'],
        },
        API_PAGE,
      ],
    )

    // Act
    const outcome = await outcomeOf(manifest, root)

    // Assert
    assert.equal(
      outcome,
      'apps/app imports @acme/shared (localDay), but none of its pages (app.html) names @acme/shared or packages/shared together with a function or schema that a file the page cites imports from it: on one of those pages, say what apps/app uses from @acme/shared and for what, naming that function or schema and citing a file that imports it.',
    )
  })
})

// Value: protects=packages that load another workspace package with an expression: an awaited dynamic import() takes the whole module, so a page must name the package, and a property read from a require call (require('@acme/shared/day').localDay) must be named with the package; fails_when=either load is read as no import and a Wiki that never says what the package takes from the other is published; why_new=Cycle 0118 hosted CodeRabbit review of PR 305 (Major); seam=none (the real renderer); no_claim=that a specifier built at run time or a bundler alias is read
test('an awaited dynamic import and a property read from a require call each owe a sentence', async () => {
  await inProject(async (root) => {
    // Arrange
    const manifest = await manifestOf(
      root,
      {
        ...WORKSPACE,
        'apps/app/src/today.ts':
          "export const today = async (now: string): Promise<string> => (await import('@acme/shared')).localDay(now)\n",
        'apps/api/src/router.ts':
          "exports.route = (at: string): string => require('@acme/shared/day').localDay(at)\n",
      },
      [
        SHARED_PAGE,
        {
          path: 'app.html',
          text: 'The app shows the day the clock is in.',
          cites: ['apps/app/src/today.ts'],
        },
        {
          path: 'api.html',
          text: 'The API answers with the day of a tap.',
          cites: ['apps/api/src/router.ts'],
        },
      ],
    )

    // Act
    const outcome = await outcomeOf(manifest, root)

    // Assert
    assert.equal(
      outcome,
      'apps/app imports @acme/shared, but none of its pages (app.html) names @acme/shared or packages/shared together with a function or schema that a file the page cites imports from it: on one of those pages, say what apps/app uses from @acme/shared and for what, naming that function or schema and citing a file that imports it. apps/api imports @acme/shared (localDay), but none of its pages (api.html) names @acme/shared or packages/shared together with a function or schema that a file the page cites imports from it: on one of those pages, say what apps/api uses from @acme/shared and for what, naming that function or schema and citing a file that imports it.',
    )
  })
})

// Value: protects=TypeScript files that name another package's type as import('…').Type: that is a type, not a load that runs, so it owes no sentence, as an import type statement owes none; fails_when=reading expression loads makes a type written as import('@acme/shared').Day count as an import of the shared package; why_new=Cycle 0118 hosted CodeRabbit review of PR 305 (expression loads are now read, and TypeScript writes types the same way); seam=none (the real renderer); no_claim=that an import() whose promise is passed on without await or .then is read
test('a TypeScript type written as an import of the shared package owes no sentence', async () => {
  await inProject(async (root) => {
    // Arrange
    const manifest = await manifestOf(
      root,
      {
        ...WORKSPACE,
        'apps/app/src/today.ts':
          "export type Day = import('@acme/shared').Day\nexport const today = (now: string): Day => now.slice(0, 10)\n",
      },
      [
        SHARED_PAGE,
        {
          path: 'app.html',
          text: 'The app shows the day the clock is in.',
          cites: ['apps/app/src/today.ts'],
        },
        API_PAGE,
      ],
    )

    // Act
    const outcome = await outcomeOf(manifest, root)

    // Assert
    assert.equal(outcome, 'rendered')
  })
})

// Value: protects=Vue and Svelte components: only their <script> elements run, so import text in a template (a code sample) owes no sentence while the script's own import still does; fails_when=a template's sample import makes the app owe a sentence about a function its code never imports, or the script's import goes unread; why_new=Cycle 0118 hosted CodeRabbit review of PR 305 (Minor); seam=none (the real renderer); no_claim=that an Astro component's frontmatter is told apart from its template
test('a Vue component owes a sentence for its script import but not for import text in its template', async () => {
  await inProject(async (root) => {
    // Arrange
    const manifest = await manifestOf(
      root,
      {
        ...WORKSPACE,
        'apps/app/src/today.ts':
          'export const today = (now: string): string => now.slice(0, 10)\n',
        'apps/app/src/Today.vue':
          "<template>\n  <code>import { localDay } from '@acme/shared'</code>\n</template>\n<script setup lang=\"ts\">\nimport { dayBounds } from '@acme/shared'\nconst bounds = dayBounds(new Date().toISOString())\n</script>\n",
      },
      [
        SHARED_PAGE,
        {
          path: 'app.html',
          text: 'The app shows the day the clock is in.',
          cites: ['apps/app/src/today.ts', 'apps/app/src/Today.vue'],
        },
        API_PAGE,
      ],
    )

    // Act
    const outcome = await outcomeOf(manifest, root)

    // Assert
    assert.equal(
      outcome,
      'apps/app imports @acme/shared (dayBounds), but none of its pages (app.html) names @acme/shared or packages/shared together with a function or schema that a file the page cites imports from it: on one of those pages, say what apps/app uses from @acme/shared and for what, naming that function or schema and citing a file that imports it.',
    )
  })
})

// Value: protects=the citation a page's sentence rests on: an inline link whose line is past the end of the importing file cites nothing, as the coverage rule already holds, so it cannot make the page's explanation count; fails_when=a page that names the package and the function but cites the importing file only through a link to line 99999 satisfies the rule; why_new=Cycle 0118 hosted CodeRabbit review of PR 305 (Minor); seam=none (the real renderer); no_claim=that a link inside the file's range points at the import
test('an app page whose only link to the importing file names a line past its end does not satisfy the rule', async () => {
  await inProject(async (root) => {
    // Arrange
    const files = {
      ...WORKSPACE,
      'apps/app/src/clock.ts': 'export const TICK_MS = 1000\n',
    }
    const query = new URLSearchParams({
      root,
      path: 'apps/app/src/today.ts',
      line: '99999',
      sha256: createHash('sha256')
        .update(files['apps/app/src/today.ts'])
        .digest('hex'),
    })
    const linkPastTheEnd = `vscode://laststance.codebook/source?${query.toString().replaceAll('&', '&amp;')}`
    const manifest = await manifestOf(root, files, [
      {
        ...SHARED_PAGE,
        cites: [
          'packages/shared/src/day.ts',
          'packages/shared/package.json',
          'apps/app/src/today.ts',
        ],
      },
      {
        path: 'app.html',
        text: `The app imports localDay from @acme/shared in <a href="${linkPastTheEnd}">today.ts</a> to show the day the clock is in.`,
        cites: ['apps/app/src/clock.ts'],
      },
      API_PAGE,
    ])

    // Act
    const outcome = await outcomeOf(manifest, root)

    // Assert
    assert.equal(
      outcome,
      'apps/app imports @acme/shared (localDay), but none of its pages (app.html) names @acme/shared or packages/shared together with a function or schema that a file the page cites imports from it: on one of those pages, say what apps/app uses from @acme/shared and for what, naming that function or schema and citing a file that imports it.',
    )
  })
})

/** A Cargo workspace of a core crate and a CLI crate whose Rust code uses `find_unused` from `fallow-core`. */
const CARGO_WORKSPACE = {
  'Cargo.toml': '[workspace]\nmembers = ["crates/*"]\n',
  'crates/core/Cargo.toml': '[package]\nname = "fallow-core"\n',
  'crates/core/src/lib.rs':
    'pub mod analyze {\n    pub fn find_unused() -> usize { 0 }\n}\npub const MAX_DEPTH: usize = 8;\n',
  'crates/cli/Cargo.toml':
    '[package]\nname = "fallow-cli"\n[dependencies]\nfallow-core = { path = "../core" }\n',
  'crates/cli/src/main.rs':
    'use fallow_core::analyze::find_unused;\nfn main() {\n    let _ = find_unused();\n}\n',
}

/** The overview page of {@link CARGO_WORKSPACE}, about `crates/core`. */
const CARGO_CORE_PAGE = {
  path: 'index.html',
  text: 'The core crate analyzes modules to find unused exports.',
  cites: ['crates/core/src/lib.rs'],
}

// Value: protects=a learner reading a Rust Cargo workspace Wiki's crate pages: a CLI crate page that never says what it uses from another workspace crate must be refused, naming the Cargo package, Rust crate identifier, folder and imported item; fails_when=render-wiki.mjs discovers only package.json workspaces and skips Cargo.toml/.rs cross-crate imports; why_new=Cycle 0178 (Rust LLM Wiki); seam=none (the real renderer); no_claim=that the agent writes deep prose once it names the import
test('a Cargo workspace Wiki whose crate page never says what it uses from another workspace crate is refused, and publishes once named by package name, crate identifier or folder', async () => {
  await inProject(async (root) => {
    // Arrange
    const refusedManifest = await manifestOf(root, CARGO_WORKSPACE, [
      CARGO_CORE_PAGE,
      {
        path: 'cli.html',
        text: 'The command line tool prints a report to stdout.',
        cites: ['crates/cli/src/main.rs'],
      },
    ])
    const byPackageName = await manifestOf(root, CARGO_WORKSPACE, [
      CARGO_CORE_PAGE,
      {
        path: 'cli.html',
        text: 'The CLI calls find_unused from fallow-core to report unused exports.',
        cites: ['crates/cli/src/main.rs'],
      },
    ])
    const byCrateIdent = await manifestOf(root, CARGO_WORKSPACE, [
      CARGO_CORE_PAGE,
      {
        path: 'cli.html',
        text: 'The CLI calls fallow_core::analyze::find_unused to compute unused exports.',
        cites: ['crates/cli/src/main.rs'],
      },
    ])
    const byFolder = await manifestOf(root, CARGO_WORKSPACE, [
      CARGO_CORE_PAGE,
      {
        path: 'cli.html',
        text: 'The CLI runs find_unused from crates/core to produce its report.',
        cites: ['crates/cli/src/main.rs'],
      },
    ])

    // Act
    const outcomes = {
      refused: await outcomeOf(refusedManifest, root),
      byPackageName: await outcomeOf(byPackageName, root),
      byCrateIdent: await outcomeOf(byCrateIdent, root),
      byFolder: await outcomeOf(byFolder, root),
    }

    // Assert
    assert.deepEqual(outcomes, {
      refused:
        'crates/cli imports fallow-core (find_unused), but none of its pages (cli.html) names fallow-core, fallow_core or crates/core together with a function or schema that a file the page cites imports from it: on one of those pages, say what crates/cli uses from fallow-core and for what, naming that function or schema and citing a file that imports it.',
      byPackageName: 'rendered',
      byCrateIdent: 'rendered',
      byFolder: 'rendered',
    })
  })
})

// Value: protects=Cargo crates whose `[lib] name` differs from `[package] name` (or uses single quotes / comments in Cargo.toml): Rust code imports the `[lib]` identifier, so the renderer must resolve it back to the crate; fails_when=Cargo.toml parsing reads only `[package] name` or breaks on trailing comments; why_new=Cycle 0178 (Rust LLM Wiki); seam=none (the real renderer); no_claim=renamed `[dependencies]` table aliases
test('a Cargo crate whose [lib] name overrides [package] name resolves imports by the library identifier', async () => {
  await inProject(async (root) => {
    // Arrange
    const manifest = await manifestOf(
      root,
      {
        ...CARGO_WORKSPACE,
        'crates/core/Cargo.toml':
          '[package]\nname = "fallow-core" # package name\n[lib]\nname = \'fallow_engine\' # custom lib name\n',
        'crates/cli/src/main.rs':
          'use fallow_engine::scan_workspace;\nfn main() { scan_workspace(); }\n',
      },
      [
        CARGO_CORE_PAGE,
        {
          path: 'cli.html',
          text: 'The CLI prints results.',
          cites: ['crates/cli/src/main.rs'],
        },
      ],
    )

    // Act
    const outcome = await outcomeOf(manifest, root)

    // Assert
    assert.equal(
      outcome,
      'crates/cli imports fallow-core (scan_workspace), but none of its pages (cli.html) names fallow-core, fallow_engine or crates/core together with a function or schema that a file the page cites imports from it: on one of those pages, say what crates/cli uses from fallow-core and for what, naming that function or schema and citing a file that imports it.',
    )
  })
})

// Value: protects=Cargo crates with a `[lib]` table without its own `name` followed by a `[[bin]]` table with a different `name`: `[[bin]]` must close the `[lib]` section so the binary's name never overwrites the library's import identifier; fails_when=CARGO_SECTION fails to match `[[bin]]` array-of-tables headers; why_new=Cycle 0178 (Rust LLM Wiki); seam=none (the real renderer); no_claim=arbitrary TOML table nesting
test('a [[bin]] table after [lib] in Cargo.toml does not override the crate library import identifier', async () => {
  await inProject(async (root) => {
    // Arrange
    const manifest = await manifestOf(
      root,
      {
        ...CARGO_WORKSPACE,
        'crates/core/Cargo.toml':
          '[package]\nname = "fallow-core"\n[lib]\npath = "src/lib.rs"\n[[bin]]\nname = "fallow-bin"\npath = "src/main.rs"\n',
        'crates/cli/src/main.rs':
          'use fallow_core::analyze::find_unused;\nfn main() { let _ = find_unused(); }\n',
      },
      [
        CARGO_CORE_PAGE,
        {
          path: 'cli.html',
          text: 'The CLI prints results.',
          cites: ['crates/cli/src/main.rs'],
        },
      ],
    )

    // Act
    const outcome = await outcomeOf(manifest, root)

    // Assert
    assert.equal(
      outcome,
      'crates/cli imports fallow-core (find_unused), but none of its pages (cli.html) names fallow-core, fallow_core or crates/core together with a function or schema that a file the page cites imports from it: on one of those pages, say what crates/cli uses from fallow-core and for what, naming that function or schema and citing a file that imports it.',
    )
  })
})

// Value: protects=all real Rust cross-crate import syntaxes: nested `use` trees with `as` aliases, glob `*` and `extern crate` (whole-module), direct qualified paths (`fallow_core::WorkspaceConfig::load()`), and uppercase constants skipped; fails_when=nested braces, aliases, globs or direct qualified crate paths go unread or ALL_CAPS constants cause false refusals; why_new=Cycle 0178 (Rust LLM Wiki); seam=none (the real renderer); no_claim=macro-generated imports
test('Cargo workspace import verification handles nested use groups, aliases, globs, extern crate, direct qualified paths, and skips ALL_CAPS constants', async () => {
  // Arrange / Act: nested use tree + alias (exported name `unused_files`, not local alias `files`) + direct qualified path (`WorkspaceConfig`).
  const nestedAndQualified = await inProject(async (root) =>
    outcomeOf(
      await manifestOf(
        root,
        {
          ...CARGO_WORKSPACE,
          'crates/cli/src/main.rs': [
            'use ::fallow_core::analyze::{unused_files as files, MAX_DEPTH};',
            'fn main() {',
            '    let _ = files();',
            '    let _ = fallow_core::WorkspaceConfig::load();',
            '}',
          ].join('\n'),
        },
        [
          CARGO_CORE_PAGE,
          {
            path: 'cli.html',
            text: 'The CLI calls files and reads MAX_DEPTH from fallow-core.',
            cites: ['crates/cli/src/main.rs'],
          },
        ],
      ),
      root,
    ),
  )
  // Arrange / Act: glob `use` alone refuses when crate is unnamed, publishes when crate is named.
  const globRefused = await inProject(async (root) =>
    outcomeOf(
      await manifestOf(
        root,
        {
          ...CARGO_WORKSPACE,
          'crates/cli/src/main.rs':
            'use fallow_core::prelude::*;\nfn main() {}\n',
        },
        [
          CARGO_CORE_PAGE,
          {
            path: 'cli.html',
            text: 'The CLI delegates analysis.',
            cites: ['crates/cli/src/main.rs'],
          },
        ],
      ),
      root,
    ),
  )
  const globSatisfied = await inProject(async (root) =>
    outcomeOf(
      await manifestOf(
        root,
        {
          ...CARGO_WORKSPACE,
          'crates/cli/src/main.rs':
            'use fallow_core::prelude::*;\nfn main() {}\n',
        },
        [
          CARGO_CORE_PAGE,
          {
            path: 'cli.html',
            text: 'The CLI delegates analysis to fallow-core.',
            cites: ['crates/cli/src/main.rs'],
          },
        ],
      ),
      root,
    ),
  )
  // Arrange / Act: `extern crate` alone refuses when crate is unnamed, publishes when crate is named.
  const externRefused = await inProject(async (root) =>
    outcomeOf(
      await manifestOf(
        root,
        {
          ...CARGO_WORKSPACE,
          'crates/cli/src/main.rs': 'extern crate fallow_core;\nfn main() {}\n',
        },
        [
          CARGO_CORE_PAGE,
          {
            path: 'cli.html',
            text: 'The CLI links the library.',
            cites: ['crates/cli/src/main.rs'],
          },
        ],
      ),
      root,
    ),
  )
  const externSatisfied = await inProject(async (root) =>
    outcomeOf(
      await manifestOf(
        root,
        {
          ...CARGO_WORKSPACE,
          'crates/cli/src/main.rs': 'extern crate fallow_core;\nfn main() {}\n',
        },
        [
          CARGO_CORE_PAGE,
          {
            path: 'cli.html',
            text: 'The CLI links fallow-core directly.',
            cites: ['crates/cli/src/main.rs'],
          },
        ],
      ),
      root,
    ),
  )
  // Arrange / Act: importing only an ALL_CAPS constant owes no sentence.
  const constantOnly = await inProject(async (root) =>
    outcomeOf(
      await manifestOf(
        root,
        {
          ...CARGO_WORKSPACE,
          'crates/cli/src/main.rs':
            'use fallow_core::MAX_DEPTH;\nfn main() { let _ = MAX_DEPTH; }\n',
        },
        [
          CARGO_CORE_PAGE,
          {
            path: 'cli.html',
            text: 'The CLI prints a depth summary.',
            cites: ['crates/cli/src/main.rs'],
          },
        ],
      ),
      root,
    ),
  )

  // Assert
  const wholeCrateRefusal =
    'crates/cli imports fallow-core, but none of its pages (cli.html) names fallow-core, fallow_core or crates/core together with a function or schema that a file the page cites imports from it: on one of those pages, say what crates/cli uses from fallow-core and for what, naming that function or schema and citing a file that imports it.'
  assert.deepEqual(
    {
      nestedAndQualified,
      globRefused,
      globSatisfied,
      externRefused,
      externSatisfied,
      constantOnly,
    },
    {
      nestedAndQualified:
        'crates/cli imports fallow-core (unused_files, WorkspaceConfig), but none of its pages (cli.html) names fallow-core, fallow_core or crates/core together with a function or schema that a file the page cites imports from it: on one of those pages, say what crates/cli uses from fallow-core and for what, naming that function or schema and citing a file that imports it.',
      globRefused: wholeCrateRefusal,
      globSatisfied: 'rendered',
      externRefused: wholeCrateRefusal,
      externSatisfied: 'rendered',
      constantOnly: 'rendered',
    },
  )
})

// Value: protects=Rust comments, nested block comments, raw strings, char literals, lifetimes, `#[cfg(test)]` blocks, and Rust test/bench files: none of them produce false cross-crate import refusals, while a real import after lifetimes and char literals is still enforced; fails_when=lifetimes like `'a` are misread as string literals, nested `/* /* */ */` comments terminate early, raw strings `r#"..."#` leak fake `use` lines, or `#[cfg(test)]` dev-dependency imports trigger refusals; why_new=Cycle 0178 (Rust LLM Wiki); seam=none (the real renderer); no_claim=arbitrary proc-macro syntax
test('Rust comments, nested block comments, raw strings, #[cfg(test)] items, and Rust test or bench files owe no sentence, while lifetimes and char literals do not hide real imports', async () => {
  // Arrange / Act: only comments, strings, #[cfg(test)] and test/bench files reference fallow_core.
  const ignoredOnly = await inProject(async (root) =>
    outcomeOf(
      await manifestOf(
        root,
        {
          ...CARGO_WORKSPACE,
          'crates/cli/src/main.rs': [
            '// use fallow_core::from_line_comment;',
            '/* outer /* use fallow_core::from_nested_comment; */ still comment use fallow_core::still_in_outer; */',
            'const DOC: &str = r#"use fallow_core::from_raw_string;"#;',
            'const QUOTE: &str = "use fallow_core::from_string;";',
            '#[cfg(test)]',
            'mod tests {',
            '    use fallow_core::from_cfg_test_mod;',
            '    fn t() { let _ = from_cfg_test_mod(); }',
            '}',
            '#[cfg(test)]',
            'use fallow_core::from_cfg_test_use;',
            '#[cfg(test)]',
            'const TEST_COUNT: usize = { 0 } + fallow_core::from_cfg_test_const();',
            'fn main() {}',
          ].join('\n'),
          'crates/cli/tests/integration.rs':
            'use fallow_core::from_integration_test;\nfn t() { let _ = from_integration_test(); }\n',
          'crates/cli/benches/perf.rs':
            'use fallow_core::from_bench;\nfn b() { let _ = from_bench(); }\n',
          'crates/cli/src/tests.rs':
            'use fallow_core::from_tests_rs;\nfn t() { let _ = from_tests_rs(); }\n',
          'crates/cli/src/cli_tests.rs':
            'use fallow_core::from_suffix_tests;\nfn t() { let _ = from_suffix_tests(); }\n',
        },
        [
          CARGO_CORE_PAGE,
          {
            path: 'cli.html',
            text: 'The CLI runs standalone without calling core in production code.',
            cites: [
              'crates/cli/src/main.rs',
              'crates/cli/tests/integration.rs',
              'crates/cli/benches/perf.rs',
              'crates/cli/src/tests.rs',
              'crates/cli/src/cli_tests.rs',
            ],
          },
        ],
      ),
      root,
    ),
  )
  // Arrange / Act: lifetimes (`'a`, `'static`) and char literals (`'"'`, `'{'`) precede a real import.
  const afterLifetimesAndChars = await inProject(async (root) =>
    outcomeOf(
      await manifestOf(
        root,
        {
          ...CARGO_WORKSPACE,
          'crates/cli/src/main.rs': [
            "fn pick<'a>(a: &'a str, b: &'static str) -> &'a str {",
            `    let quote = '"';`,
            "    let brace = '{';",
            "    let escaped = '\\'';",
            '    if quote == brace || escaped == quote { a } else { b }',
            '}',
            'fn main() { let _ = fallow_core::analyze::find_unused(); }',
          ].join('\n'),
        },
        [
          CARGO_CORE_PAGE,
          {
            path: 'cli.html',
            text: 'The CLI formats strings.',
            cites: ['crates/cli/src/main.rs'],
          },
        ],
      ),
      root,
    ),
  )

  // Assert
  assert.deepEqual(
    { ignoredOnly, afterLifetimesAndChars },
    {
      ignoredOnly: 'rendered',
      afterLifetimesAndChars:
        'crates/cli imports fallow-core (find_unused), but none of its pages (cli.html) names fallow-core, fallow_core or crates/core together with a function or schema that a file the page cites imports from it: on one of those pages, say what crates/cli uses from fallow-core and for what, naming that function or schema and citing a file that imports it.',
    },
  )
})

// Value: protects=hybrid npm + Cargo folders (NAPI crates like oxc's `napi/*` that contain both package.json and Cargo.toml): JS/TS imports and Rust crate imports are checked independently without folder-ownership collision; fails_when=a shared package array lets package.json shadow Cargo.toml (or vice versa) in `ownerOf`/`isMostlyAbout`; why_new=Cycle 0178 (Rust LLM Wiki); seam=none (the real renderer); no_claim=binding code generation between Rust and JS
test('a hybrid NAPI folder holding both package.json and Cargo.toml checks npm and Cargo workspace imports independently', async () => {
  await inProject(async (root) => {
    // Arrange
    const hybridFiles = {
      'packages/shared/package.json': '{ "name": "@oxc/shared" }\n',
      'packages/shared/src/index.ts':
        'export function parseJs() { return 1 }\n',
      'crates/core/Cargo.toml': '[package]\nname = "oxc-core"\n',
      'crates/core/src/lib.rs': 'pub fn parse_rs() -> u32 { 1 }\n',
      'napi/parser/package.json': '{ "name": "@oxc/parser" }\n',
      'napi/parser/Cargo.toml':
        '[package]\nname = "oxc-parser-napi"\n[dependencies]\noxc-core = { path = "../../crates/core" }\n',
      'napi/parser/index.ts':
        "import { parseJs } from '@oxc/shared'\nexport const run = () => parseJs()\n",
      'napi/parser/src/lib.rs':
        'use oxc_core::parse_rs;\npub fn bind() -> u32 { parse_rs() }\n',
    }
    const basePages = [
      {
        path: 'index.html',
        text: 'Shared JS utilities and core Rust parser.',
        cites: ['packages/shared/src/index.ts', 'crates/core/src/lib.rs'],
      },
    ]
    const missingBoth = await manifestOf(root, hybridFiles, [
      ...basePages,
      {
        path: 'napi.html',
        text: 'The NAPI binding exposes a parser.',
        cites: ['napi/parser/index.ts', 'napi/parser/src/lib.rs'],
      },
    ])
    const explainsBoth = await manifestOf(root, hybridFiles, [
      ...basePages,
      {
        path: 'napi.html',
        text: 'The NAPI wrapper imports parseJs from @oxc/shared in JavaScript and calls parse_rs from oxc-core in Rust.',
        cites: ['napi/parser/index.ts', 'napi/parser/src/lib.rs'],
      },
    ])

    // Act
    const outcomes = {
      missingBoth: await outcomeOf(missingBoth, root),
      explainsBoth: await outcomeOf(explainsBoth, root),
    }

    // Assert
    assert.deepEqual(outcomes, {
      missingBoth:
        'napi/parser imports @oxc/shared (parseJs), but none of its pages (napi.html) names @oxc/shared or packages/shared together with a function or schema that a file the page cites imports from it: on one of those pages, say what napi/parser uses from @oxc/shared and for what, naming that function or schema and citing a file that imports it. napi/parser imports oxc-core (parse_rs), but none of its pages (napi.html) names oxc-core, oxc_core or crates/core together with a function or schema that a file the page cites imports from it: on one of those pages, say what napi/parser uses from oxc-core and for what, naming that function or schema and citing a file that imports it.',
      explainsBoth: 'rendered',
    })
  })
})

// Value: protects=publishing Rust files with adversarial runs of spaces, hashes or nested comments in linear time while verifying padded imports are actually detected; fails_when=a Rust scanner or pattern backtracks quadratically or silently ignores the padded file; why_new=Cycle 0178 (Rust LLM Wiki), strengthened in Cycle 0179; seam=none (the real renderer); no_claim=arbitrary pathological files outside these shapes
test('a Rust file with long runs of spaces, hashes and comments is scanned in well under a second', async () => {
  await inProject(async (root) => {
    // Arrange: main.rs imports nothing while padded.rs imports a unique symbol `padded_scan`, so ignoring padded.rs fails the refusal assertion.
    const paddedFiles = {
      ...CARGO_WORKSPACE,
      'crates/cli/src/main.rs': 'fn main() {}\n',
      'crates/cli/src/padded.rs': [
        `use${' '.repeat(6000)}fallow_core::analyze::padded_scan;`,
        `const S: &str = r${'#'.repeat(4000)}not_a_raw_string;`,
        `${'/* '.repeat(10000)}${' */'.repeat(10000)}`,
        'pub fn ok() { let _ = padded_scan(); }',
      ].join('\n'),
    }
    const missingPadded = await manifestOf(root, paddedFiles, [
      CARGO_CORE_PAGE,
      {
        path: 'cli.html',
        text: 'The CLI runs startup checks without naming core functions.',
        cites: ['crates/cli/src/main.rs', 'crates/cli/src/padded.rs'],
      },
    ])
    const explainedPadded = await manifestOf(root, paddedFiles, [
      CARGO_CORE_PAGE,
      {
        path: 'cli.html',
        text: 'The CLI calls padded_scan from fallow-core.',
        cites: ['crates/cli/src/main.rs', 'crates/cli/src/padded.rs'],
      },
    ])
    const started = performance.now()

    // Act
    const refusedOutcome = await outcomeOf(missingPadded, root)
    const renderedOutcome = await outcomeOf(explainedPadded, root)

    // Assert
    assert.equal(
      refusedOutcome,
      'crates/cli imports fallow-core (padded_scan), but none of its pages (cli.html) names fallow-core, fallow_core or crates/core together with a function or schema that a file the page cites imports from it: on one of those pages, say what crates/cli uses from fallow-core and for what, naming that function or schema and citing a file that imports it.',
    )
    assert.equal(renderedOutcome, 'rendered')
    // gstack-timing-ok: linear scan finishes in a few ms; 2,000 ms leaves wide margin under load while catching quadratic stalls.
    assert.ok(performance.now() - started < 2000)
  })
})

// Value: protects=Cargo workspaces whose root `Cargo.toml` declares both `[workspace]` and `[package]` alongside one child crate: the root crate is discovered and verified without treating an empty folder string as matching every article; fails_when=only `*/Cargo.toml` manifests are discovered (leaving 1 crate and skipping checks) or root folder `""` matches every page; why_new=Cycle 0178 review round (Codex P1 + CodeRabbit); seam=none (the real renderer); no_claim=virtual workspaces without `[package]`
test('a Cargo workspace with a root [package] Cargo.toml and one child crate enforces cross-crate imports cleanly', async () => {
  const rootFiles = {
    'Cargo.toml':
      '[workspace]\nmembers = ["crates/core"]\n[package]\nname = "my-app"\n[dependencies]\nshared-core = { path = "crates/core" }\n',
    'src/main.rs': 'use shared_core::run_core;\nfn main() { run_core(); }\n',
    'crates/core/Cargo.toml': '[package]\nname = "shared-core"\n',
    'crates/core/src/lib.rs': 'pub fn run_core() {}\n',
  }
  const rootRefused = await inProject(async (root) =>
    outcomeOf(
      await manifestOf(root, rootFiles, [
        {
          path: 'index.html',
          text: 'The shared library runs core work.',
          cites: ['crates/core/src/lib.rs'],
        },
        {
          path: 'app.html',
          text: 'The root binary starts up.',
          cites: ['src/main.rs'],
        },
      ]),
      root,
    ),
  )
  const rootExplained = await inProject(async (root) =>
    outcomeOf(
      await manifestOf(root, rootFiles, [
        {
          path: 'index.html',
          text: 'The shared library runs core work.',
          cites: ['crates/core/src/lib.rs'],
        },
        {
          path: 'app.html',
          text: 'The root binary calls run_core from shared-core on startup.',
          cites: ['src/main.rs'],
        },
      ]),
      root,
    ),
  )
  // Also verify child crate importing root crate (target.folder === "") does not falsely match empty string.
  const childImportingRootRefused = await inProject(async (root) =>
    outcomeOf(
      await manifestOf(
        root,
        {
          'Cargo.toml':
            '[workspace]\nmembers = ["crates/ext"]\n[package]\nname = "root-lib"\n',
          'src/lib.rs': 'pub fn root_entry() {}\n',
          'crates/ext/Cargo.toml':
            '[package]\nname = "ext-crate"\n[dependencies]\nroot-lib = { path = "../.." }\n',
          'crates/ext/src/lib.rs':
            'use root_lib::root_entry;\npub fn ext() { root_entry(); }\n',
        },
        [
          {
            path: 'index.html',
            text: 'The root library provides helpers.',
            cites: ['src/lib.rs'],
          },
          {
            path: 'ext.html',
            text: 'The extension crate calls root_entry.',
            cites: ['crates/ext/src/lib.rs'],
          },
        ],
      ),
      root,
    ),
  )

  assert.deepEqual(
    { rootRefused, rootExplained, childImportingRootRefused },
    {
      rootRefused:
        'my-app imports shared-core (run_core), but none of its pages (app.html) names shared-core, shared_core or crates/core together with a function or schema that a file the page cites imports from it: on one of those pages, say what my-app uses from shared-core and for what, naming that function or schema and citing a file that imports it.',
      rootExplained: 'rendered',
      childImportingRootRefused:
        'crates/ext imports root-lib (root_entry), but none of its pages (ext.html) names root-lib or root_lib together with a function or schema that a file the page cites imports from it: on one of those pages, say what crates/ext uses from root-lib and for what, naming that function or schema and citing a file that imports it.',
    },
  )
})

// Value: protects=owner-scoped Cargo dependency resolution: renamed dependencies (`engine = { package = "fallow-core" }`), unrelated local `mod` names, `[dev-dependencies]`, raw identifiers (`r#match`) and comment-spaced `::` qualified paths; fails_when=a global workspace map misses renamed deps, misclassifies local modules as unrelated workspace crates, or splits `r#match` / comment-spaced `::`; why_new=Cycle 0178 review round (Codex P2 + CodeRabbit Major/Minor); seam=none (the real renderer); no_claim=workspace dependency inheritance outside the crate's own `[dependencies]`
test('Cargo crate resolution honors renamed dependencies, ignores non-dependency local modules and dev-dependencies, and reads raw identifiers and comment-spaced :: paths', async () => {
  // 1. Renamed dependency (`engine = { package = "fallow-core" }`) with raw identifier & comment-spaced `::`.
  const renamedRefused = await inProject(async (root) =>
    outcomeOf(
      await manifestOf(
        root,
        {
          ...CARGO_WORKSPACE,
          'crates/cli/Cargo.toml':
            '[package]\nname = "fallow-cli"\n[dependencies]\nengine = { package = "fallow-core", path = "../core" }\n',
          'crates/cli/src/main.rs':
            'fn main() { let _ = engine /* comment */ ::r#match(); }\n',
        },
        [
          CARGO_CORE_PAGE,
          {
            path: 'cli.html',
            text: 'The CLI runs checks.',
            cites: ['crates/cli/src/main.rs'],
          },
        ],
      ),
      root,
    ),
  )
  const renamedByAlias = await inProject(async (root) =>
    outcomeOf(
      await manifestOf(
        root,
        {
          ...CARGO_WORKSPACE,
          'crates/cli/Cargo.toml':
            '[package]\nname = "fallow-cli"\n[dependencies.engine]\npackage = "fallow-core"\npath = "../core"\n',
          'crates/cli/src/main.rs':
            'fn main() { let _ = engine /* comment */ ::r#match(); }\n',
        },
        [
          CARGO_CORE_PAGE,
          {
            path: 'cli.html',
            text: 'The CLI calls match via the engine crate.',
            cites: ['crates/cli/src/main.rs'],
          },
        ],
      ),
      root,
    ),
  )
  // 2. Crate without `fallow-core` in `[dependencies]` (only `[dev-dependencies]` and a local `mod fallow_core`).
  const localModIgnored = await inProject(async (root) =>
    outcomeOf(
      await manifestOf(
        root,
        {
          ...CARGO_WORKSPACE,
          'crates/cli/Cargo.toml':
            '[package]\nname = "fallow-cli"\n[dev-dependencies]\nfallow-core = { path = "../core" }\n',
          'crates/cli/src/main.rs':
            'mod fallow_core { pub fn scan() {} }\nuse fallow_core::scan;\nfn main() { scan(); fallow_core::scan(); }\n',
        },
        [
          CARGO_CORE_PAGE,
          {
            path: 'cli.html',
            text: 'The CLI scans locally without depending on any other crate.',
            cites: ['crates/cli/src/main.rs'],
          },
        ],
      ),
      root,
    ),
  )

  assert.deepEqual(
    { renamedRefused, renamedByAlias, localModIgnored },
    {
      renamedRefused:
        'crates/cli imports fallow-core (match), but none of its pages (cli.html) names fallow-core, fallow_core, crates/core or engine together with a function or schema that a file the page cites imports from it: on one of those pages, say what crates/cli uses from fallow-core and for what, naming that function or schema and citing a file that imports it.',
      renamedByAlias: 'rendered',
      localModIgnored: 'rendered',
    },
  )
})

// Value: protects=Cargo `[workspace.dependencies]` inheritance, local `path`-only matching (so registry `log = "0.4"` never collides with a same-named workspace crate), `[build-dependencies]` scoped strictly to `build.rs`, TOML `#` comment stripping, `#![cfg(test)]` file skipping, `#[cfg(test)] const unsafe fn` block stripping, leading `r#` in `use` paths and range-adjacent `0..engine::limit()` paths; fails_when=workspace deps are missed, registry deps match workspace crates by name alone, build-deps leak into `src/main.rs`, or comments/cfg(test)/range syntax misparse; why_new=Cycle 0178 final-range review; seam=none (the real renderer); no_claim=workspace `default-members` filtering
test('Cargo workspace inheritance, path-only matching, build-dependencies scoping, TOML comments and Rust cfg(test)/range syntax behave accurately', async () => {
  // 1. Virtual root `[workspace.dependencies]` inherited via `engine.workspace = true` + range-adjacent `0..engine::limit()` + TOML comments + `#![cfg(test)]` + `const unsafe fn` + leading `r#` use path.
  const workspaceDepFiles = {
    'Cargo.toml': [
      '[workspace]',
      'members = ["crates/core", "crates/type", "crates/cli"]',
      '[workspace.dependencies]',
      'engine = { package = "fallow-core", path = "crates/core/" } # package = "other"',
      'type = { path = "crates/type" } # path = "wrong"',
    ].join('\n'),
    'crates/core/Cargo.toml': '[package]\nname = "fallow-core"\n',
    'crates/core/src/lib.rs': 'pub fn limit() -> usize { 4 }\n',
    'crates/type/Cargo.toml': '[package]\nname = "type"\n',
    'crates/type/src/lib.rs': 'pub fn scan() {}\n',
    'crates/cli/Cargo.toml': [
      '[package]',
      'name = "fallow-cli"',
      '[dependencies]',
      'engine.workspace = true # package = "bogus"',
      'type = { workspace = true }',
    ].join('\n'),
    'crates/cli/src/main.rs': [
      '#[cfg(test)]',
      'const unsafe fn probe() -> usize { 1 }',
      'mod checks { #![cfg(test)] use engine::inline_only; fn c() { inline_only(); } }',
      'use r#type::scan;',
      'fn main() { scan(); for _ in 0..engine::limit() {} }',
    ].join('\n'),
    'crates/cli/src/test_support.rs':
      '#![cfg(test)]\nuse engine::never_required;\npub fn t() { never_required(); }\n',
  }
  const workspaceInheritedRefused = await inProject(async (root) =>
    outcomeOf(
      await manifestOf(root, workspaceDepFiles, [
        {
          path: 'index.html',
          text: 'Core sets limits.',
          cites: ['crates/core/src/lib.rs'],
        },
        {
          path: 'type.html',
          text: 'Type crate scans inputs.',
          cites: ['crates/type/src/lib.rs'],
        },
        {
          path: 'cli.html',
          text: 'The CLI runs startup checks.',
          cites: ['crates/cli/src/main.rs', 'crates/cli/src/test_support.rs'],
        },
      ]),
      root,
    ),
  )
  const workspaceInheritedExplained = await inProject(async (root) =>
    outcomeOf(
      await manifestOf(root, workspaceDepFiles, [
        {
          path: 'index.html',
          text: 'Core sets limits.',
          cites: ['crates/core/src/lib.rs'],
        },
        {
          path: 'type.html',
          text: 'Type crate scans inputs.',
          cites: ['crates/type/src/lib.rs'],
        },
        {
          path: 'cli.html',
          text: 'The CLI invokes scan from type and bounds loops using limit from engine.',
          cites: ['crates/cli/src/main.rs', 'crates/cli/src/test_support.rs'],
        },
      ]),
      root,
    ),
  )

  // 2. Registry dependency `log = "0.4"` (no local path) never collides with workspace crate `log`; `[build-dependencies]` applies only to `build.rs`, not `src/main.rs`.
  const registryAndBuildDepFiles = {
    'crates/log/Cargo.toml': '[package]\nname = "log"\n',
    'crates/log/src/lib.rs': 'pub fn info() {}\n',
    'crates/tools/Cargo.toml': '[package]\nname = "tools"\n',
    'crates/tools/src/lib.rs': 'pub fn gen_code() {}\n',
    'crates/cli/Cargo.toml': [
      '[package]',
      'name = "fallow-cli"',
      '[dependencies]',
      'log = "0.4" # path = "../log"',
      '[build-dependencies]',
      'tools = { path = "../tools" }',
    ].join('\n'),
    'crates/cli/src/main.rs':
      'mod tools { pub fn local_only() {} }\nuse log::info;\nfn main() { info(); tools::local_only(); }\n',
    'crates/cli/build.rs': 'use tools::gen_code;\nfn main() { gen_code(); }\n',
  }
  const buildScriptOnlyRefused = await inProject(async (root) =>
    outcomeOf(
      await manifestOf(root, registryAndBuildDepFiles, [
        {
          path: 'index.html',
          text: 'Internal log helper.',
          cites: ['crates/log/src/lib.rs'],
        },
        {
          path: 'tools.html',
          text: 'Build helper generates code.',
          cites: ['crates/tools/src/lib.rs'],
        },
        {
          path: 'cli.html',
          text: 'The CLI logs startup messages.',
          cites: ['crates/cli/src/main.rs', 'crates/cli/build.rs'],
        },
      ]),
      root,
    ),
  )

  assert.deepEqual(
    {
      workspaceInheritedRefused,
      workspaceInheritedExplained,
      buildScriptOnlyRefused,
    },
    {
      workspaceInheritedRefused:
        'crates/cli imports fallow-core (limit), but none of its pages (cli.html) names fallow-core, fallow_core, crates/core or engine together with a function or schema that a file the page cites imports from it: on one of those pages, say what crates/cli uses from fallow-core and for what, naming that function or schema and citing a file that imports it. crates/cli imports type (scan), but none of its pages (cli.html) names type or crates/type together with a function or schema that a file the page cites imports from it: on one of those pages, say what crates/cli uses from type and for what, naming that function or schema and citing a file that imports it.',
      workspaceInheritedExplained: 'rendered',
      buildScriptOnlyRefused:
        'crates/cli imports tools (gen_code), but none of its pages (cli.html) names tools or crates/tools together with a function or schema that a file the page cites imports from it: on one of those pages, say what crates/cli uses from tools and for what, naming that function or schema and citing a file that imports it.',
    },
  )
})

// Value: protects=Rust 2018+ extern-prelude shadowing in Cargo workspace import verification: local `mod`/`struct`/`type`/non-extern `use` declarations in scope shadow relative `engine::scan()` and `use engine::scan;` while leading `::engine::scan()` / `use ::engine::scan;` always resolve externally and child/sibling `mod` scopes or value-namespace bindings (`let`/`fn`) never shadow extern crates; fails_when=leading `::` is discarded, local shadowing is ignored (falsely blocking publication), or file-wide checks leak across module/block boundaries; why_new=Cycle 0179 (carried Cycle 0178 PR #449 CodeRabbit Major PRRT_kwDOUfzkCc7EsHBm); seam=none (the real renderer); no_claim=macro-generated module items
test('Cargo workspace import verification respects Rust 2018+ local shadowing vs leading :: paths and module/block scope boundaries', async () => {
  const engineWorkspace = (mainRs) => ({
    'crates/engine/Cargo.toml':
      '[package]\nname = "engine"\nedition = "2021"\n',
    'crates/engine/src/lib.rs': 'pub fn scan() {}\n',
    'crates/cli/Cargo.toml':
      '[package]\nname = "cli"\nedition = "2021"\n[dependencies]\nengine = { path = "../engine" }\n',
    'crates/cli/src/main.rs': mainRs,
  })
  const check = (mainRs) =>
    inProject(async (root) =>
      outcomeOf(
        await manifestOf(root, engineWorkspace(mainRs), [
          {
            path: 'index.html',
            text: 'The engine crate scans projects.',
            cites: ['crates/engine/src/lib.rs'],
          },
          {
            path: 'cli.html',
            text: 'The CLI runs local scanning commands.',
            cites: ['crates/cli/src/main.rs'],
          },
        ]),
        root,
      ),
    )

  // Act: 3 required cases from PR #449 Major + scope-boundary and namespace cases verified against rustc 2021.
  const outcomes = {
    // 1. In-scope `mod engine` + relative `engine::scan()` only -> local, no explanation required.
    localModRelative: await check(
      'mod engine { pub fn scan() {} }\nfn main() { engine::scan(); }\n',
    ),
    // 2. Same crate with `mod engine` calling `::engine::scan()` -> external crate required.
    localModAbsolute: await check(
      'mod engine { pub fn scan() {} }\nfn main() { ::engine::scan(); }\n',
    ),
    // 3. Crate without local `mod engine` calling `engine::scan()` -> external crate required.
    unshadowedRelative: await check('fn main() { engine::scan(); }\n'),
    // Sibling inline `mod a { mod engine {} }` does not shadow file-level `engine::scan()`.
    siblingModDoesNotShadow: await check(
      'mod a { mod engine { pub fn scan() {} } }\nfn main() { engine::scan(); }\n',
    ),
    // Child inline `mod child {}` does not inherit parent's `mod engine` in Rust 2018+.
    childModDoesNotInherit: await check(
      'mod engine { pub fn scan() {} }\nmod child { pub fn f() { engine::scan(); } }\nfn main() { child::f(); }\n',
    ),
    // Inside `mod engine { ... }` itself, `engine::scan()` refers to external crate `engine`.
    insideModOwnBodyExternal: await check(
      'mod engine { pub fn scan() {} pub fn call_ext() { engine::scan(); } }\nfn main() { engine::call_ext(); }\n',
    ),
    // Block-local `mod engine` shadows within that block and nested blocks, not outside.
    blockLocalModShadows: await check(
      'fn main() { mod engine { pub fn scan() {} } { engine::scan(); } }\n',
    ),
    innerBlockModDoesNotLeak: await check(
      'fn main() { { mod engine { pub fn scan() {} } } engine::scan(); }\n',
    ),
    // `pub(crate) mod r#engine`, `struct`, `type`, and non-extern `use` bindings shadow relative paths.
    rawModAndTypeShadow: await check(
      'pub(crate) mod r#engine { pub fn scan() {} }\nfn main() { engine::scan(); }\n',
    ),
    structShadows: await check(
      'struct engine; impl engine { fn scan() {} }\nfn main() { engine::scan(); }\n',
    ),
    useAliasShadows: await check(
      'mod local { pub fn scan() {} }\nuse local as engine;\nfn main() { engine::scan(); }\n',
    ),
    // `use engine::scan;` is shadowed by in-scope `mod engine`, while `use ::engine::scan;` and `use ::{engine::scan};` remain external.
    localModShadowsRelativeUse: await check(
      'mod engine { pub fn scan() {} }\nuse engine::scan;\nfn main() { scan(); }\n',
    ),
    absoluteUseBypassesLocalMod: await check(
      'mod engine { pub fn scan() {} }\nuse ::engine::scan;\nfn main() { scan(); }\n',
    ),
    absoluteGroupUseBypassesLocalMod: await check(
      'mod engine { pub fn scan() {} }\nuse ::{engine::scan};\nfn main() { scan(); }\n',
    ),
    // Value-namespace `let engine` / `fn engine()` never shadow type/module extern prelude.
    valueBindingDoesNotShadow: await check(
      'fn engine() {}\nfn main() { engine(); let engine = 1; let _ = engine; engine::scan(); }\n',
    ),
    // Value-namespace `use crate::helpers::engine;` (importing a function) does not shadow extern crate `engine`.
    valueUseImportDoesNotShadow: await check(
      'mod helpers { pub fn engine() {} }\nuse crate::helpers::engine;\nfn main() { engine(); engine::scan(); }\n',
    ),
    // Module-only `use crate::helpers::engine::{self};` and inline-module `use crate::helpers::engine;` both shadow extern crate `engine`.
    moduleSelfUseShadows: await check(
      'mod helpers { pub mod engine { pub fn scan() {} } }\nuse crate::helpers::engine::{self};\nfn main() { engine::scan(); }\n',
    ),
    inlineModulePlainUseShadows: await check(
      'mod helpers { pub mod engine { pub fn scan() {} } }\nuse crate::helpers::engine;\nfn main() { engine::scan(); }\n',
    ),
    // Associated `type engine` inside `trait` and `impl` (including compact `pub(crate)trait` and spaced `pub(crate) trait`) does not shadow extern crate `engine` in methods.
    traitAssocTypeDoesNotShadow: await check(
      'pub(crate) trait Driver { type engine; fn run() { engine::scan(); } }\nfn main() {}\n',
    ),
    compactVisTraitAssocTypeDoesNotShadow: await check(
      'pub(crate)trait Driver { type engine; fn run() { engine::scan(); } }\nfn main() {}\n',
    ),
    implAssocTypeDoesNotShadow: await check(
      'trait Driver { type engine; fn run(); }\nstruct S;\nimpl Driver for S { type engine = (); fn run() { engine::scan(); } }\nfn main() { S::run(); }\n',
    ),
    // Cross-file local module `crates/cli/src/helpers/engine.rs` imported via plain `use crate::helpers::engine;` shadows extern crate `engine`.
    crossFileModulePlainUseShadows: await inProject(async (root) =>
      outcomeOf(
        await manifestOf(
          root,
          {
            ...engineWorkspace(
              'mod helpers;\nuse crate::helpers::engine;\nfn main() { engine::scan(); }\n',
            ),
            'crates/cli/src/helpers/mod.rs': 'pub mod engine;\n',
            'crates/cli/src/helpers/engine.rs': 'pub fn scan() {}\n',
          },
          [
            {
              path: 'index.html',
              text: 'The engine crate scans projects.',
              cites: ['crates/engine/src/lib.rs'],
            },
            {
              path: 'cli.html',
              text: 'The CLI delegates to local helpers.',
              cites: [
                'crates/cli/src/main.rs',
                'crates/cli/src/helpers/mod.rs',
                'crates/cli/src/helpers/engine.rs',
              ],
            },
          ],
        ),
        root,
      ),
    ),
    // Unreferenced `helpers/engine.rs` on disk without `mod engine;` in `helpers/mod.rs` does NOT make `use crate::helpers::engine;` shadow extern crate `engine`.
    unreferencedFileDoesNotShadow: await inProject(async (root) =>
      outcomeOf(
        await manifestOf(
          root,
          {
            ...engineWorkspace(
              'mod helpers;\nuse crate::helpers::engine;\nfn main() { engine(); engine::scan(); }\n',
            ),
            'crates/cli/src/helpers/mod.rs': 'pub fn engine() {}\n',
            'crates/cli/src/helpers/engine.rs': 'pub fn unused() {}\n',
          },
          [
            {
              path: 'index.html',
              text: 'The engine crate scans projects.',
              cites: ['crates/engine/src/lib.rs'],
            },
            {
              path: 'cli.html',
              text: 'The CLI delegates to local helpers.',
              cites: [
                'crates/cli/src/main.rs',
                'crates/cli/src/helpers/mod.rs',
                'crates/cli/src/helpers/engine.rs',
              ],
            },
          ],
        ),
        root,
      ),
    ),
    // In a submodule `src/consumer.rs`, `use crate::helpers::engine;` resolves from the crate root (`src/main.rs`), not `consumer.rs`'s own inline `mod helpers`.
    submoduleCrateUseResolvesFromCrateRoot: await inProject(async (root) =>
      outcomeOf(
        await manifestOf(
          root,
          {
            ...engineWorkspace(
              'mod helpers { pub fn engine() {} }\nmod consumer;\nfn main() { consumer::run(); }\n',
            ),
            'crates/cli/src/consumer.rs':
              'mod helpers { pub mod engine { pub fn scan() {} } }\nuse crate::helpers::engine;\npub fn run() { engine(); engine::scan(); }\n',
          },
          [
            {
              path: 'index.html',
              text: 'The engine crate scans projects.',
              cites: ['crates/engine/src/lib.rs'],
            },
            {
              path: 'cli.html',
              text: 'The CLI delegates to consumer.',
              cites: ['crates/cli/src/main.rs', 'crates/cli/src/consumer.rs'],
            },
          ],
        ),
        root,
      ),
    ),
    // Absolute external value `use ::std::env::args as engine;` does not resolve to competing local `mod std { pub mod env { pub mod args {} } }`.
    absoluteUseSkipsLocalModLookup: await check(
      'mod std { pub mod env { pub mod args { pub fn scan() {} } } }\nuse ::std::env::args as engine;\nfn main() { let _ = engine(); engine::scan(); }\n',
    ),
    // Single-segment uppercase constant `use VALUE as engine;` occupies only the value namespace and does not shadow extern crate `engine`.
    uppercaseConstAliasDoesNotShadow: await check(
      'const VALUE: i32 = 1;\nfn main() { use VALUE as engine; let _ = engine; engine::scan(); }\n',
    ),
    // Absolute external type `use ::std::string::String as engine;` and acronym-prefixed `use std::ffi::CStr as engine;` shadow extern crate `engine`, while enum variant `use ::std::io::ErrorKind::NotFound as engine;` stays value-namespace only.
    absoluteExternalTypeAliasShadows: await check(
      'use ::std::string::String as engine;\nfn main() { let _ = engine::new(); }\n',
    ),
    acronymTypeAliasShadows: await check(
      'use std::ffi::CStr as engine;\nfn main() { let _ = engine::from_bytes_with_nul(b"\\0"); }\n',
    ),
    enumVariantAliasDoesNotShadow: await check(
      'use ::std::io::ErrorKind::NotFound as engine;\nfn main() { let _ = engine; engine::scan(); }\n',
    ),
    // Binary target `src/bin/tool.rs` resolves top-level `mod helpers;` relative to `src/bin/`.
    singleFileBinTargetRootModShadows: await inProject(async (root) =>
      outcomeOf(
        await manifestOf(
          root,
          {
            'crates/engine/Cargo.toml':
              '[package]\nname = "engine"\nedition = "2021"\n',
            'crates/engine/src/lib.rs': 'pub fn scan() {}\n',
            'crates/cli/Cargo.toml':
              '[package]\nname = "cli"\nedition = "2021"\n[dependencies]\nengine = { path = "../engine" }\n',
            'crates/cli/src/bin/tool.rs':
              'mod helpers;\nuse crate::helpers::engine;\nfn main() { engine::scan(); }\n',
            'crates/cli/src/bin/helpers.rs':
              'pub mod engine { pub fn scan() {} }\n',
          },
          [
            {
              path: 'index.html',
              text: 'The engine crate scans projects.',
              cites: ['crates/engine/src/lib.rs'],
            },
            {
              path: 'cli.html',
              text: 'The CLI binary delegates to local helpers.',
              cites: [
                'crates/cli/src/bin/tool.rs',
                'crates/cli/src/bin/helpers.rs',
              ],
            },
          ],
        ),
        root,
      ),
    ),
    // Single-hop `use crate::helpers as engine;` resolves `helpers` in the crate root.
    singleHopCrateAliasShadows: await check(
      'mod helpers { pub fn scan() {} }\nmod sub { use crate::helpers as engine; pub fn run() { engine::scan(); } }\nfn main() { sub::run(); }\n',
    ),
    // Binary-only submodule resolves `crate::` from `src/main.rs` (where `helpers::engine` is a fn), NOT `src/lib.rs` (where `helpers::engine` is a mod).
    binarySubmoduleUsesMainCrateRoot: await inProject(async (root) =>
      outcomeOf(
        await manifestOf(
          root,
          {
            'crates/engine/Cargo.toml':
              '[package]\nname = "engine"\nedition = "2021"\n',
            'crates/engine/src/lib.rs': 'pub fn scan() {}\n',
            'crates/cli/Cargo.toml':
              '[package]\nname = "cli"\nedition = "2021"\n[dependencies]\nengine = { path = "../engine" }\n',
            'crates/cli/src/lib.rs':
              'pub mod helpers { pub mod engine { pub fn scan() {} } }\n',
            'crates/cli/src/main.rs':
              'mod helpers { pub fn engine() {} }\nmod bin_sub;\nfn main() { bin_sub::run(); }\n',
            'crates/cli/src/bin_sub.rs':
              'use crate::helpers::engine;\npub fn run() { engine(); engine::scan(); }\n',
          },
          [
            {
              path: 'index.html',
              text: 'The engine crate scans projects.',
              cites: ['crates/engine/src/lib.rs'],
            },
            {
              path: 'cli.html',
              text: 'The CLI delegates to bin_sub.',
              cites: [
                'crates/cli/src/lib.rs',
                'crates/cli/src/main.rs',
                'crates/cli/src/bin_sub.rs',
              ],
            },
          ],
        ),
        root,
      ),
    ),
    // Cross-file re-export `pub use self::implementation as engine;` is resolved regardless of file ordering (`aaa_consumer.rs` listed before `zzz_helpers.rs`).
    crossFileReexportOrderIndependent: await inProject(async (root) =>
      outcomeOf(
        await manifestOf(
          root,
          {
            'crates/engine/Cargo.toml':
              '[package]\nname = "engine"\nedition = "2021"\n',
            'crates/engine/src/lib.rs': 'pub fn scan() {}\n',
            'crates/cli/Cargo.toml':
              '[package]\nname = "cli"\nedition = "2021"\n[dependencies]\nengine = { path = "../engine" }\n',
            'crates/cli/src/aaa_consumer.rs':
              'use crate::zzz_helpers::engine;\npub fn run() { engine::scan(); }\n',
            'crates/cli/src/main.rs':
              'mod aaa_consumer;\nmod zzz_helpers;\nfn main() { aaa_consumer::run(); }\n',
            'crates/cli/src/zzz_helpers.rs':
              'pub mod implementation { pub fn scan() {} }\npub use self::implementation as engine;\n',
          },
          [
            {
              path: 'index.html',
              text: 'The engine crate scans projects.',
              cites: ['crates/engine/src/lib.rs'],
            },
            {
              path: 'cli.html',
              text: 'The CLI delegates to zzz_helpers.',
              cites: [
                'crates/cli/src/aaa_consumer.rs',
                'crates/cli/src/main.rs',
                'crates/cli/src/zzz_helpers.rs',
              ],
            },
          ],
        ),
        root,
      ),
    ),
    // Aliasing another extern crate `use backend as engine;` shadows unrelated dependency `engine` (only `backend` owes explanation).
    externCrateAliasShadowsUnrelatedDep: await inProject(async (root) =>
      outcomeOf(
        await manifestOf(
          root,
          {
            'crates/backend/Cargo.toml':
              '[package]\nname = "backend"\nedition = "2021"\n',
            'crates/backend/src/lib.rs': 'pub fn scan() {}\n',
            'crates/engine/Cargo.toml':
              '[package]\nname = "engine"\nedition = "2021"\n',
            'crates/engine/src/lib.rs': 'pub fn scan() {}\n',
            'crates/cli/Cargo.toml':
              '[package]\nname = "cli"\nedition = "2021"\n[dependencies]\nbackend = { path = "../backend" }\nengine = { path = "../engine" }\n',
            'crates/cli/src/main.rs':
              'use backend as engine;\nfn main() { engine::scan(); }\n',
          },
          [
            {
              path: 'index.html',
              text: 'Backend and engine crates.',
              cites: ['crates/backend/src/lib.rs', 'crates/engine/src/lib.rs'],
            },
            {
              path: 'cli.html',
              text: 'The CLI links backend directly.',
              cites: ['crates/cli/src/main.rs'],
            },
          ],
        ),
        root,
      ),
    ),
    // `#[path = "support.rs"] mod helpers;` resolves `support.rs` (both from crate root and from an out-of-line submodule's containing directory) when resolving `use crate::helpers::engine;`.
    pathAttrModShadows: await inProject(async (root) =>
      outcomeOf(
        await manifestOf(
          root,
          {
            ...engineWorkspace(
              '#[path = "support.rs"]\nmod helpers;\nuse crate::helpers::engine;\nfn main() { engine::scan(); }\n',
            ),
            'crates/cli/src/support.rs':
              'pub mod engine { pub fn scan() {} }\n',
          },
          [
            {
              path: 'index.html',
              text: 'The engine crate scans projects.',
              cites: ['crates/engine/src/lib.rs'],
            },
            {
              path: 'cli.html',
              text: 'The CLI delegates to local support.',
              cites: ['crates/cli/src/main.rs', 'crates/cli/src/support.rs'],
            },
          ],
        ),
        root,
      ),
    ),
    pathAttrInSubmoduleShadows: await inProject(async (root) =>
      outcomeOf(
        await manifestOf(
          root,
          {
            ...engineWorkspace(
              'mod foo;\nuse crate::foo::helpers::engine;\nfn main() { engine::scan(); }\n',
            ),
            'crates/cli/src/foo.rs':
              '#[path = "support.rs"]\npub mod helpers;\n',
            'crates/cli/src/support.rs':
              'pub mod engine { pub fn scan() {} }\n',
          },
          [
            {
              path: 'index.html',
              text: 'The engine crate scans projects.',
              cites: ['crates/engine/src/lib.rs'],
            },
            {
              path: 'cli.html',
              text: 'The CLI delegates through foo to support.',
              cites: [
                'crates/cli/src/main.rs',
                'crates/cli/src/foo.rs',
                'crates/cli/src/support.rs',
              ],
            },
          ],
        ),
        root,
      ),
    ),
    // `#[path = "\x66oo.rs"]` and `#[path = "\u{0_0_0_0_6_6}oo.rs"]` decode cooked Rust string escapes (counting hex digits, not underscores).
    pathAttrCookedEscapeShadows: await inProject(async (root) =>
      outcomeOf(
        await manifestOf(
          root,
          {
            ...engineWorkspace(
              '#[path = "\\x66oo.rs"]\nmod helpers;\nuse crate::helpers::engine;\nfn main() { engine::scan(); }\n',
            ),
            'crates/cli/src/foo.rs': 'pub mod engine { pub fn scan() {} }\n',
          },
          [
            {
              path: 'index.html',
              text: 'The engine crate scans projects.',
              cites: ['crates/engine/src/lib.rs'],
            },
            {
              path: 'cli.html',
              text: 'The CLI delegates to local foo.',
              cites: ['crates/cli/src/main.rs', 'crates/cli/src/foo.rs'],
            },
          ],
        ),
        root,
      ),
    ),
    pathAttrUnicodeUnderscoreShadows: await inProject(async (root) =>
      outcomeOf(
        await manifestOf(
          root,
          {
            ...engineWorkspace(
              '#[path = "\\u{0_0_0_0_6_6}oo.rs"]\nmod helpers;\nuse crate::helpers::engine;\nfn main() { engine::scan(); }\n',
            ),
            'crates/cli/src/foo.rs': 'pub mod engine { pub fn scan() {} }\n',
          },
          [
            {
              path: 'index.html',
              text: 'The engine crate scans projects.',
              cites: ['crates/engine/src/lib.rs'],
            },
            {
              path: 'cli.html',
              text: 'The CLI delegates to local foo.',
              cites: ['crates/cli/src/main.rs', 'crates/cli/src/foo.rs'],
            },
          ],
        ),
        root,
      ),
    ),
    crossFileSuperShadows: await inProject(async (root) =>
      outcomeOf(
        await manifestOf(
          root,
          {
            ...engineWorkspace(
              'mod helpers { pub mod engine { pub fn scan() {} } }\nmod consumer;\nfn main() { consumer::run(); }\n',
            ),
            'crates/cli/src/consumer.rs':
              'use super::helpers::engine;\npub fn run() { engine::scan(); }\n',
          },
          [
            {
              path: 'index.html',
              text: 'The engine crate scans projects.',
              cites: ['crates/engine/src/lib.rs'],
            },
            {
              path: 'cli.html',
              text: 'The CLI delegates to consumer.',
              cites: ['crates/cli/src/main.rs', 'crates/cli/src/consumer.rs'],
            },
          ],
        ),
        root,
      ),
    ),
    crossFileSelfSuperShadows: await inProject(async (root) =>
      outcomeOf(
        await manifestOf(
          root,
          {
            ...engineWorkspace(
              'mod helpers { pub mod engine { pub fn scan() {} } }\nmod consumer;\nfn main() { consumer::run(); }\n',
            ),
            'crates/cli/src/consumer.rs':
              'use self::super::helpers::engine;\npub fn run() { engine::scan(); }\n',
          },
          [
            {
              path: 'index.html',
              text: 'The engine crate scans projects.',
              cites: ['crates/engine/src/lib.rs'],
            },
            {
              path: 'cli.html',
              text: 'The CLI delegates to consumer.',
              cites: ['crates/cli/src/main.rs', 'crates/cli/src/consumer.rs'],
            },
          ],
        ),
        root,
      ),
    ),
    // Chained module aliases (`use crate::helpers as facade; use facade::engine;`) traverse resolved alias targets (at module level, cross-file, and in function blocks).
    chainedModuleAliasShadows: await check(
      'mod helpers { pub mod engine { pub fn scan() {} } }\nuse crate::helpers as facade;\nuse facade::engine;\nfn main() { engine::scan(); }\n',
    ),
    chainedModuleAliasInBlockShadows: await check(
      'mod helpers { pub mod engine { pub fn scan() {} } }\nfn main() { use crate::helpers as facade; use facade::engine; engine::scan(); }\n',
    ),
    crossFilePubUseFacadeShadows: await inProject(async (root) =>
      outcomeOf(
        await manifestOf(
          root,
          {
            ...engineWorkspace(
              'mod a;\nmod b;\nuse crate::b::facade::engine;\nfn main() { engine::scan(); }\n',
            ),
            'crates/cli/src/a.rs':
              'pub mod inner { pub mod engine { pub fn scan() {} } }\n',
            'crates/cli/src/b.rs': 'pub use crate::a::inner as facade;\n',
          },
          [
            {
              path: 'index.html',
              text: 'The engine crate scans projects.',
              cites: ['crates/engine/src/lib.rs'],
            },
            {
              path: 'cli.html',
              text: 'The CLI delegates through facade b to a.',
              cites: [
                'crates/cli/src/main.rs',
                'crates/cli/src/a.rs',
                'crates/cli/src/b.rs',
              ],
            },
          ],
        ),
        root,
      ),
    ),
    // Uppercase local function `pub fn Scan()` imported via `use crate::helpers::Scan as engine;` occupies only the value namespace (does NOT shadow extern crate `engine`), whereas `pub struct Scan;` does shadow it.
    uppercaseLocalFnDoesNotShadow: await check(
      'mod helpers { #[allow(non_snake_case)] pub fn Scan() {} }\nuse crate::helpers::Scan as engine;\nfn main() { engine(); engine::scan(); }\n',
    ),
    uppercaseLocalStructShadows: await check(
      'mod helpers { pub struct Scan; impl Scan { pub fn scan() {} } }\nuse crate::helpers::Scan as engine;\nfn main() { engine::scan(); }\n',
    ),
    // Unconditionally disabled `#[cfg(any())] mod engine {}` / `#[cfg(false)] mod engine {}` do NOT shadow extern `engine::scan()`, while active `#[cfg(all())] mod engine {}` does.
    cfgAnyDisabledModDoesNotShadow: await check(
      '#[cfg(any())] mod engine { pub fn scan() {} }\nfn main() { engine::scan(); }\n',
    ),
    cfgFalseDisabledModDoesNotShadow: await check(
      '#[cfg(false)] mod engine { pub fn scan() {} }\nfn main() { engine::scan(); }\n',
    ),
    cfgAllEnabledModShadows: await check(
      '#[cfg(all())] mod engine { pub fn scan() {} }\nfn main() { engine::scan(); }\n',
    ),
    // Disabled `#[cfg(any())]` on a match arm or struct field stops at that arm/field and never masks the live arm's `engine::scan()`.
    cfgAnyMatchArmKeepsLiveArm: await check(
      'fn main() { let x = 1; match x { #[cfg(any())] 0 => 0, _ => engine::scan(), } }\n',
    ),
    cfgAnyMatchBlockArmKeepsLiveArm: await check(
      'fn main() { let x = 1; match x { #[cfg(any())] 0 => { let _ = 1; } _ => engine::scan(), } }\n',
    ),
    // Disabled `#[cfg(any())]` on a block statement (`if ... {}`, `if ... {} else {}`) stops at its closing `}` without swallowing the live statement after it, and skips commas inside generic `<u8, engine::Type>` arguments.
    cfgAnyIfStmtKeepsLiveCall: await check(
      'fn main() { #[cfg(any())] if true {} engine::scan(); }\n',
    ),
    cfgAnyIfElseStmtKeepsLiveCall: await check(
      'fn main() { #[cfg(any())] if true { let _ = 1; } else { let _ = 2; } engine::scan(); }\n',
    ),
    cfgAnyTurbofishCommaStaysMasked: await check(
      'fn helper<A, B>() {}\nfn main() { #[cfg(any())] let _ = helper::<u8, engine::Type>(); }\n',
    ),
    cfgAnyComparisonFieldKeepsLiveSibling: await check(
      'struct Flags { on: bool }\nfn main() { let (x, y) = (0, 1); let _ = Flags { #[cfg(any())] off: x < y, on: engine::scan() > 0 }; }\n',
    ),
    cfgAnyIfBlockConditionStaysMasked: await check(
      'fn enabled() -> bool { true }\nfn main() { #[cfg(any())] if { enabled() } { engine::scan(); } }\n',
    ),
    cfgAnyAsyncPostfixCallStaysMasked: await check(
      'fn main() { #[cfg(any())] async {}.then(engine::scan); }\n',
    ),
    // Unexpanded `macro_rules!` tokens (`[]`, `()`, `{}`) never register as local declarations, while real `mod engine` still does.
    macroRulesBracketsDoesNotShadow: await check(
      'macro_rules! unused [ () => (mod engine { pub fn scan() {} }); ];\nfn main() { engine::scan(); }\n',
    ),
    macroRulesBracketsUseDoesNotShadow: await check(
      'mod helpers { pub mod engine { pub fn scan() {} } }\nmacro_rules! unused [ () => (use crate::helpers::engine;); ];\nfn main() { engine::scan(); }\n',
    ),
  }

  // Assert
  const expectedRefusal =
    'crates/cli imports engine (scan), but none of its pages (cli.html) names engine or crates/engine together with a function or schema that a file the page cites imports from it: on one of those pages, say what crates/cli uses from engine and for what, naming that function or schema and citing a file that imports it.'
  assert.deepEqual(outcomes, {
    localModRelative: 'rendered',
    localModAbsolute: expectedRefusal,
    unshadowedRelative: expectedRefusal,
    siblingModDoesNotShadow: expectedRefusal,
    childModDoesNotInherit: expectedRefusal,
    insideModOwnBodyExternal: expectedRefusal,
    blockLocalModShadows: 'rendered',
    innerBlockModDoesNotLeak: expectedRefusal,
    rawModAndTypeShadow: 'rendered',
    structShadows: 'rendered',
    useAliasShadows: 'rendered',
    localModShadowsRelativeUse: 'rendered',
    absoluteUseBypassesLocalMod: expectedRefusal,
    absoluteGroupUseBypassesLocalMod: expectedRefusal,
    valueBindingDoesNotShadow: expectedRefusal,
    valueUseImportDoesNotShadow: expectedRefusal,
    moduleSelfUseShadows: 'rendered',
    inlineModulePlainUseShadows: 'rendered',
    traitAssocTypeDoesNotShadow: expectedRefusal,
    compactVisTraitAssocTypeDoesNotShadow: expectedRefusal,
    implAssocTypeDoesNotShadow: expectedRefusal,
    crossFileModulePlainUseShadows: 'rendered',
    unreferencedFileDoesNotShadow: expectedRefusal,
    submoduleCrateUseResolvesFromCrateRoot: expectedRefusal,
    absoluteUseSkipsLocalModLookup: expectedRefusal,
    uppercaseConstAliasDoesNotShadow: expectedRefusal,
    absoluteExternalTypeAliasShadows: 'rendered',
    acronymTypeAliasShadows: 'rendered',
    enumVariantAliasDoesNotShadow: expectedRefusal,
    singleFileBinTargetRootModShadows: 'rendered',
    singleHopCrateAliasShadows: 'rendered',
    binarySubmoduleUsesMainCrateRoot: expectedRefusal,
    crossFileReexportOrderIndependent: 'rendered',
    externCrateAliasShadowsUnrelatedDep: 'rendered',
    pathAttrModShadows: 'rendered',
    pathAttrInSubmoduleShadows: 'rendered',
    pathAttrCookedEscapeShadows: 'rendered',
    pathAttrUnicodeUnderscoreShadows: 'rendered',
    crossFileSuperShadows: 'rendered',
    crossFileSelfSuperShadows: 'rendered',
    chainedModuleAliasShadows: 'rendered',
    chainedModuleAliasInBlockShadows: 'rendered',
    crossFilePubUseFacadeShadows: 'rendered',
    uppercaseLocalFnDoesNotShadow: expectedRefusal,
    uppercaseLocalStructShadows: 'rendered',
    cfgAnyDisabledModDoesNotShadow: expectedRefusal,
    cfgFalseDisabledModDoesNotShadow: expectedRefusal,
    cfgAllEnabledModShadows: 'rendered',
    cfgAnyMatchArmKeepsLiveArm: expectedRefusal,
    cfgAnyMatchBlockArmKeepsLiveArm: expectedRefusal,
    cfgAnyIfStmtKeepsLiveCall: expectedRefusal,
    cfgAnyIfElseStmtKeepsLiveCall: expectedRefusal,
    cfgAnyTurbofishCommaStaysMasked: 'rendered',
    cfgAnyComparisonFieldKeepsLiveSibling: expectedRefusal,
    cfgAnyIfBlockConditionStaysMasked: 'rendered',
    cfgAnyAsyncPostfixCallStaysMasked: 'rendered',
    macroRulesBracketsDoesNotShadow: expectedRefusal,
    macroRulesBracketsUseDoesNotShadow: expectedRefusal,
  })
})

// Value: protects=npm workspace packages named `bench` or `benches` (regression from sharing Rust benchmark path exclusion) while still excluding `bench/`/`benches/` folders inside npm packages, plus Rust scanner edge cases (`r#use`, `as r#ident`, const-generic `{ ... }` in `#[cfg(test)] fn`, long comment whitespace before `#[cfg(test)]` items, independent multi-workspace `[workspace.dependencies]`, and explicit `[package] workspace = "../ws"` membership); fails_when=npm `packages/bench` is skipped, npm `packages/app/bench/run.ts` triggers false refusal, `r#use` swallows external calls, `as r#match` drops the symbol, const-generic `{ 1 + 1 }` ends `#[cfg(test)]` stripping early, or Cargo workspace inheritance breaks; why_new=Cycle 0179 audit + Codex review; seam=none (the real renderer); no_claim=non-standard Cargo workspace layouts
test('npm bench packages stay verified while Rust r#use, raw aliases, const-generic cfg(test) items and separate Cargo workspaces scan accurately', async () => {
  // 1. npm package named `packages/bench` still owes cross-package explanation, while `packages/app/bench/run.ts` inside an npm package stays excluded.
  const npmBenchRefused = await inProject(async (root) =>
    outcomeOf(
      await manifestOf(
        root,
        {
          'packages/shared/package.json': '{ "name": "@acme/shared" }\n',
          'packages/shared/src/index.ts':
            'export function parse() { return 1 }\n',
          'packages/bench/package.json': '{ "name": "@acme/bench" }\n',
          'packages/bench/src/index.ts':
            "import { parse } from '@acme/shared'\nexport const run = () => parse()\n",
        },
        [
          {
            path: 'index.html',
            text: 'Shared parser helpers.',
            cites: ['packages/shared/src/index.ts'],
          },
          {
            path: 'bench.html',
            text: 'The bench package runs workloads.',
            cites: ['packages/bench/src/index.ts'],
          },
        ],
      ),
      root,
    ),
  )
  const npmInnerBenchIgnored = await inProject(async (root) =>
    outcomeOf(
      await manifestOf(
        root,
        {
          'packages/shared/package.json': '{ "name": "@acme/shared" }\n',
          'packages/shared/src/index.ts':
            'export function parse() { return 1 }\n',
          'packages/app/package.json': '{ "name": "@acme/app" }\n',
          'packages/app/src/index.ts': 'export const run = () => 1\n',
          'packages/app/bench/run.ts':
            "import { parse } from '@acme/shared'\nexport const benchRun = () => parse()\n",
        },
        [
          {
            path: 'index.html',
            text: 'Shared parser helpers.',
            cites: ['packages/shared/src/index.ts'],
          },
          {
            path: 'app.html',
            text: 'The app runs standalone in production.',
            cites: ['packages/app/src/index.ts', 'packages/app/bench/run.ts'],
          },
        ],
      ),
      root,
    ),
  )

  // 2. `let r#use = engine::scan();` and `use engine::check as r#match;` are both enforced; const-generic `#[cfg(test)] fn` and long-comment-padded `#[cfg(test)] const` stay stripped.
  const rustScannerEdgeRefused = await inProject(async (root) =>
    outcomeOf(
      await manifestOf(
        root,
        {
          'crates/engine/Cargo.toml': '[package]\nname = "engine"\n',
          'crates/engine/src/lib.rs':
            'pub fn scan() {}\npub fn check() {}\npub fn test_only() {}\n',
          'crates/cli/Cargo.toml':
            '[package]\nname = "cli"\n[dependencies]\nengine = { path = "../engine" }\n',
          'crates/cli/src/main.rs': [
            '#[cfg(test)]',
            'fn check_buf(_: Buffer<{ 1 + 1 }>) -> Out<{ 2 < 3 }> { engine::test_only(); }',
            '#[cfg(test)]',
            `/* ${'x'.repeat(120)} */`,
            '#[allow(dead_code)]',
            `/* ${'y'.repeat(120)} */`,
            'const TEST_VAL: usize = { 0 } + engine::test_only();',
            'use engine::check as r#match;',
            'fn main() { let r#use = engine::scan(); let _ = (r#use, r#match()); }',
          ].join('\n'),
        },
        [
          {
            path: 'index.html',
            text: 'The engine crate provides helpers.',
            cites: ['crates/engine/src/lib.rs'],
          },
          {
            path: 'cli.html',
            text: 'The CLI runs startup work.',
            cites: ['crates/cli/src/main.rs'],
          },
        ],
      ),
      root,
    ),
  )

  // 3. Two independent Cargo workspaces (`ws-a/` and `ws-b/`) defining the same `[workspace.dependencies]` key `engine` do not overwrite each other, and a sibling crate with `[package] workspace = "../ws-a"` resolves its workspace dependencies.
  const multiWorkspaceRefused = await inProject(async (root) =>
    outcomeOf(
      await manifestOf(
        root,
        {
          'ws-a/Cargo.toml':
            '[workspace]\nmembers = ["crates/core", "crates/cli", "../side-cli"]\n[workspace.dependencies]\nengine = { package = "alpha-core", path = "crates/core" }\n',
          'ws-a/crates/core/Cargo.toml': '[package]\nname = "alpha-core"\n',
          'ws-a/crates/core/src/lib.rs': 'pub fn alpha_scan() {}\n',
          'ws-a/crates/cli/Cargo.toml':
            '[package]\nname = "alpha-cli"\n[dependencies]\nengine.workspace = true\n',
          'ws-a/crates/cli/src/main.rs':
            'fn main() { engine::alpha_scan(); }\n',
          'side-cli/Cargo.toml':
            '[package]\nname = "side-cli"\nworkspace = "../ws-a"\n[dependencies]\nengine.workspace = true\n',
          'side-cli/src/main.rs': 'fn main() { engine::alpha_scan(); }\n',
          'ws-b/Cargo.toml':
            '[workspace]\nmembers = ["crates/core", "crates/cli"]\n[workspace.dependencies]\nengine = { package = "beta-core", path = "crates/core" }\n',
          'ws-b/crates/core/Cargo.toml': '[package]\nname = "beta-core"\n',
          'ws-b/crates/core/src/lib.rs': 'pub fn beta_scan() {}\n',
          'ws-b/crates/cli/Cargo.toml':
            '[package]\nname = "beta-cli"\n[dependencies]\nengine.workspace = true\n',
          'ws-b/crates/cli/src/main.rs': 'fn main() { engine::beta_scan(); }\n',
          // Explicit `[package] workspace` pointing to an unindexed root must NOT fall back to ancestor `ws-b/Cargo.toml`.
          'ws-b/external-member/Cargo.toml':
            '[package]\nname = "ext-member"\nworkspace = "../../other-ws"\n[dependencies]\nengine.workspace = true\n',
          'ws-b/external-member/src/main.rs':
            'fn main() { engine::beta_scan(); }\n',
        },
        [
          {
            path: 'index.html',
            text: 'Core crates.',
            cites: [
              'ws-a/crates/core/src/lib.rs',
              'ws-b/crates/core/src/lib.rs',
            ],
          },
          {
            path: 'cli-a.html',
            text: 'Alpha CLI runs tasks.',
            cites: ['ws-a/crates/cli/src/main.rs'],
          },
          {
            path: 'side.html',
            text: 'Side CLI runs tasks.',
            cites: ['side-cli/src/main.rs'],
          },
          {
            path: 'cli-b.html',
            text: 'Beta CLI runs tasks.',
            cites: ['ws-b/crates/cli/src/main.rs'],
          },
          {
            path: 'ext.html',
            text: 'External member runs its own workspace tasks.',
            cites: ['ws-b/external-member/src/main.rs'],
          },
        ],
      ),
      root,
    ),
  )

  // Assert
  assert.deepEqual(
    {
      npmBenchRefused,
      npmInnerBenchIgnored,
      rustScannerEdgeRefused,
      multiWorkspaceRefused,
    },
    {
      npmBenchRefused:
        'packages/bench imports @acme/shared (parse), but none of its pages (bench.html) names @acme/shared or packages/shared together with a function or schema that a file the page cites imports from it: on one of those pages, say what packages/bench uses from @acme/shared and for what, naming that function or schema and citing a file that imports it.',
      npmInnerBenchIgnored: 'rendered',
      rustScannerEdgeRefused:
        'crates/cli imports engine (check, scan), but none of its pages (cli.html) names engine or crates/engine together with a function or schema that a file the page cites imports from it: on one of those pages, say what crates/cli uses from engine and for what, naming that function or schema and citing a file that imports it.',
      multiWorkspaceRefused:
        'ws-a/crates/cli imports alpha-core (alpha_scan), but none of its pages (cli-a.html) names alpha-core, alpha_core, ws-a/crates/core or engine together with a function or schema that a file the page cites imports from it: on one of those pages, say what ws-a/crates/cli uses from alpha-core and for what, naming that function or schema and citing a file that imports it. side-cli imports alpha-core (alpha_scan), but none of its pages (side.html) names alpha-core, alpha_core, ws-a/crates/core or engine together with a function or schema that a file the page cites imports from it: on one of those pages, say what side-cli uses from alpha-core and for what, naming that function or schema and citing a file that imports it. ws-b/crates/cli imports beta-core (beta_scan), but none of its pages (cli-b.html) names beta-core, beta_core, ws-b/crates/core or engine together with a function or schema that a file the page cites imports from it: on one of those pages, say what ws-b/crates/cli uses from beta-core and for what, naming that function or schema and citing a file that imports it.',
    },
  )
})

// Value: protects=Astro components in npm workspaces: imports in leading `--- ... ---` frontmatter (including after `---` inside a template literal) and in client `<script>` blocks both owe an explanation, while sample import text in Astro markup, `<style>`, HTML comments, and `<script type="application/ld+json">` never triggers a false refusal; fails_when=`COMPONENT_FILE` omits `.astro`, `scriptTextOf` fails to parse Astro frontmatter or breaks on inner `---`, or template markup leaks into `moduleStatementsOf`; why_new=Cycle 0183 Part 2 (P14 middleapi/orpc apps/content .astro support); seam=none (the real renderer); no_claim=Astro MDX files
test('an Astro component owes a sentence for frontmatter and script workspace imports but not for template, comment, style, or JSON-LD text', async () => {
  await inProject(async (root) => {
    // Arrange
    const astroFiles = {
      ...WORKSPACE,
      'apps/app/src/today.ts':
        'export const today = (now: string): string => now.slice(0, 10)\n',
      'apps/app/src/Guide.astro': [
        '\uFEFF---',
        'const sep = `',
        '---',
        '`',
        "import { formatBanner } from '@acme/shared'",
        'const banner = formatBanner(sep)',
        '---',
        '<article>',
        "  <pre><code>import { fakeTemplateImport } from '@acme/shared'</code></pre>",
        "  <!-- <script>import { fakeCommentImport } from '@acme/shared'</script> -->",
        '</article>',
        '<script type="application/ld+json">',
        '{"sample": "import { fakeJsonImport } from \'@acme/shared\'"}',
        '</script>',
        '<script>',
        '  const tag = "</script>"',
        "  import { hydrateBanner } from '@acme/shared'",
        '  hydrateBanner(tag)',
        '</script>',
        '<style>',
        "  /* import { fakeStyleImport } from '@acme/shared' */",
        '</style>',
      ].join('\n'),
    }
    const unexplained = await manifestOf(root, astroFiles, [
      SHARED_PAGE,
      {
        path: 'app.html',
        text: 'The app renders documentation banners.',
        cites: ['apps/app/src/today.ts', 'apps/app/src/Guide.astro'],
      },
      API_PAGE,
    ])
    const explained = await manifestOf(root, astroFiles, [
      SHARED_PAGE,
      {
        path: 'app.html',
        text: 'The app uses formatBanner from @acme/shared in its Astro page frontmatter and hydrateBanner in its client script.',
        cites: ['apps/app/src/today.ts', 'apps/app/src/Guide.astro'],
      },
      API_PAGE,
    ])

    // Act
    const refusedOutcome = await outcomeOf(unexplained, root)
    const acceptedOutcome = await outcomeOf(explained, root)

    // Assert
    assert.equal(
      refusedOutcome,
      'apps/app imports @acme/shared (formatBanner, hydrateBanner), but none of its pages (app.html) names @acme/shared or packages/shared together with a function or schema that a file the page cites imports from it: on one of those pages, say what apps/app uses from @acme/shared and for what, naming that function or schema and citing a file that imports it.',
    )
    assert.equal(acceptedOutcome, 'rendered')
  })
})

// Value: protects=Svelte components with `<script module>`, generic `<script lang="ts" generics="T extends Record<string, any>">`, and `"</script>"` inside strings/backticks: real script imports after string literals and generic attributes are detected while template markup imports are ignored; fails_when=`>` inside `generics="..."` or `</script>` inside a JS string ends the script scan early; why_new=Cycle 0183 Part 2; seam=none (the real renderer); no_claim=Svelte compiler runes
test('a Svelte component detects imports across module and generic script blocks containing </script> strings while ignoring template samples', async () => {
  await inProject(async (root) => {
    // Arrange
    const manifest = await manifestOf(
      root,
      {
        ...WORKSPACE,
        'apps/app/src/today.ts':
          'export const today = (now: string): string => now.slice(0, 10)\n',
        'apps/app/src/Board.svelte': [
          '<script module lang="ts">',
          "  import { parseBoard } from '@acme/shared'",
          '  export const init = () => parseBoard("ok")',
          '</script>',
          '<script lang="ts" generics="T extends Record<string, any>">',
          '  const marker = `</script> ${"</script>"}`',
          "  import { saveBoard } from '@acme/shared'",
          '  export const run = (v: T) => saveBoard(marker, v)',
          '</script>',
          '<template>',
          "  <script>import { fakeNested } from '@acme/shared'</script>",
          "  <code>import { fakeTemplate } from '@acme/shared'</code>",
          '</template>',
        ].join('\n'),
      },
      [
        SHARED_PAGE,
        {
          path: 'app.html',
          text: 'The app renders the board.',
          cites: ['apps/app/src/today.ts', 'apps/app/src/Board.svelte'],
        },
        API_PAGE,
      ],
    )

    // Act
    const outcome = await outcomeOf(manifest, root)

    // Assert
    assert.equal(
      outcome,
      'apps/app imports @acme/shared (parseBoard, saveBoard), but none of its pages (app.html) names @acme/shared or packages/shared together with a function or schema that a file the page cites imports from it: on one of those pages, say what apps/app uses from @acme/shared and for what, naming that function or schema and citing a file that imports it.',
    )
  })
})

// Value: protects=render-wiki SFC script extraction against bracket division (`a[0] / 2 // </script>`), binary/keyword regex prefixes (`x + /`/`, `typeof /`/`), `<name ` comparisons followed by prose apostrophes (`{a<b && ok} It's`), and same-line adjacent `<script>` blocks without token gluing; fails_when=any of verifier findings 1, 3, or 4 drops a workspace import or merges tokens across same-line `<script>` elements; why_new=Cycle 0183 Part 2 verifier audit findings 1, 3, 4; seam=none (the real renderer); no_claim=full JS/HTML parser conformance
test('SFC workspace import checking handles bracket division, operator/keyword regex prefixes, markup apostrophes, and same-line adjacent scripts', async () => {
  await inProject(async (root) => {
    // Arrange
    const manifest = await manifestOf(
      root,
      {
        ...WORKSPACE,
        'apps/app/src/today.ts':
          'export const today = (now: string): string => now.slice(0, 10)\n',
        'apps/app/src/Edge.svelte': [
          "<p>{a<b && ok} It's working</p>",
          '<script lang="ts">',
          '  const ratio = arr[0] / 2 // </script>',
          '  const plusRe = x + /`/.source',
          '  const plusCharClassRe = x + /[</script>]/.source',
          '  const typeRe = typeof /`/',
          "  import { afterDivision } from '@acme/shared'",
          '  export const run = () => afterDivision(ratio, plusRe, plusCharClassRe, typeRe)',
          '</script>',
          '<script>const x = 1</script><script>import { sameLineImport } from "@acme/shared"; sameLineImport(x)</script>',
        ].join('\n'),
        'apps/app/src/Edge.astro': [
          '---',
          'const ratio = arr[0] / 2 // backtick ` in comment',
          "import { astroDivisionImport } from '@acme/shared'",
          'const label = astroDivisionImport(ratio)',
          '---',
          '<p>{label}</p>',
        ].join('\n'),
      },
      [
        SHARED_PAGE,
        {
          path: 'app.html',
          text: 'The app renders edge components.',
          cites: [
            'apps/app/src/today.ts',
            'apps/app/src/Edge.svelte',
            'apps/app/src/Edge.astro',
          ],
        },
        API_PAGE,
      ],
    )

    // Act
    const outcome = await outcomeOf(manifest, root)

    // Assert
    assert.equal(
      outcome,
      'apps/app imports @acme/shared (afterDivision, sameLineImport, astroDivisionImport), but none of its pages (app.html) names @acme/shared or packages/shared together with a function or schema that a file the page cites imports from it: on one of those pages, say what apps/app uses from @acme/shared and for what, naming that function or schema and citing a file that imports it.',
    )
  })
})

// Value: protects=plain JS/TS and Astro files against flat backtick scanning in `moduleTextOf` (`${s.replace(/`/, "")}`, `${"`"}`, `${`/*`}`, nested template URLs), regex-prefix regressions (`++`, `--`, TS `!`, `.in`, `.new`, `?.of`, `.return`, `.if`, `?.if`, `this.#if`, `$in`, `$new`, `export default /`/g`), and LF/CRLF string line continuations (`\\\n`, `\\\r\n`); fails_when=a nested template literal or division-preceding token corrupts following imports or a multiline string leaks a fake import; why_new=Cycle 0183 Part 2 OCR review findings 1, 2, 4 + Pass 1 tautology fixes; seam=none (the real renderer); no_claim=full ECMAScript parser conformance
test('moduleTextOf handles nested template literals, regex-prefix edge cases, and LF/CRLF string continuations in plain TS and Astro files', async () => {
  const refusalFor = (names) =>
    `apps/app imports @acme/shared (${names}), but none of its pages (app.html) names @acme/shared or packages/shared together with a function or schema that a file the page cites imports from it: on one of those pages, say what apps/app uses from @acme/shared and for what, naming that function or schema and citing a file that imports it.`

  const isolatedTsGroup = (filesByName) =>
    inProject(async (root) => {
      const files = {
        ...WORKSPACE,
        'apps/app/src/today.ts':
          'export const today = (now: string): string => now.slice(0, 10)\n',
        ...Object.fromEntries(
          Object.entries(filesByName).map(([name, body]) => [
            `apps/app/src/${name}`,
            body,
          ]),
        ),
      }
      return outcomeOf(
        await manifestOf(root, files, [
          SHARED_PAGE,
          {
            path: 'app.html',
            text: 'The app runs calculations.',
            cites: [
              'apps/app/src/today.ts',
              ...Object.keys(filesByName).map((name) => `apps/app/src/${name}`),
            ],
          },
          API_PAGE,
        ]),
        root,
      )
    })

  // Arrange & Act
  const nestedTemplates = await inProject(async (root) =>
    outcomeOf(
      await manifestOf(
        root,
        {
          ...WORKSPACE,
          'apps/app/src/today.ts': [
            'const cleaned = `${s.replace(/`/, "")}`',
            'const quoteBacktick = `${"`"}`',
            'const commentBacktick = `${`/*`}`',
            'const nestedUrl = `https://example.com/${link}`',
            "import { afterNestedTemplate } from '@acme/shared'",
            'const { staticTpl } = require(`@acme/shared`)',
            'export const run = () => [cleaned, quoteBacktick, commentBacktick, nestedUrl, afterNestedTemplate, staticTpl]',
          ].join('\n'),
          'apps/app/src/Card.astro': [
            '---',
            'const link = "docs"',
            'const url = `https://example.com/${link}`',
            'const cleaned = `${url.replace(/`/, "")}`',
            "import { astroNestedTemplate } from '@acme/shared'",
            'const label = astroNestedTemplate(cleaned)',
            '---',
            '<p>{label}</p>',
          ].join('\n'),
        },
        [
          SHARED_PAGE,
          {
            path: 'app.html',
            text: 'The app formats links.',
            cites: ['apps/app/src/today.ts', 'apps/app/src/Card.astro'],
          },
          API_PAGE,
        ],
      ),
      root,
    ),
  )

  // Each division/regex-prefix case lives in its own file with a single unpaired backtick or `/*` so two bugs cannot cancel across cases.
  const postfixOps = await isolatedTsGroup({
    'inc.ts':
      "const a = count++ / 2 // /*\nimport { afterInc } from '@acme/shared'\nexport const run = () => afterInc(a)\n",
    'dec.ts':
      "const b = x-- / 2 // `\nimport { afterDec } from '@acme/shared'\nexport const run = () => afterDec(b)\n",
    'nonNullIdent.ts':
      "const c = count! / 2 // `\nimport { afterNonNullIdent } from '@acme/shared'\nexport const run = () => afterNonNullIdent(c)\n",
  })

  const nonNullIndexAndCall = await isolatedTsGroup({
    'nonNullIndex.ts':
      "const d = arr[0]! / 2 // /*\nimport { afterNonNullIndex } from '@acme/shared'\nexport const run = () => afterNonNullIndex(d)\n",
    'nonNullCall.ts':
      "const e = fn()! / 2 // `\nimport { afterNonNullCall } from '@acme/shared'\nexport const run = () => afterNonNullCall(e)\n",
    'defaultRegex.ts':
      "export default /`/g\nimport { afterDefaultRegex } from '@acme/shared'\nexport const run = () => afterDefaultRegex()\n",
  })

  const memberAndDollarKeywords = await isolatedTsGroup({
    'dotIn.ts':
      "const a = metrics.in / total // `\nimport { afterDotIn } from '@acme/shared'\nexport const run = () => afterDotIn(a)\n",
    'dotNew.ts':
      "const b = stats.new / total // /*\nimport { afterDotNew } from '@acme/shared'\nexport const run = () => afterDotNew(b)\n",
    'dollarIn.ts':
      "const c = $in / 2 // `\nimport { afterDollarIn } from '@acme/shared'\nexport const run = () => afterDollarIn(c)\n",
  })

  const optionalAndDollarNew = await isolatedTsGroup({
    'dollarNew.ts':
      "const d = $new / 2 // /*\nimport { afterDollarNew } from '@acme/shared'\nexport const run = () => afterDollarNew(d)\n",
    'dotReturn.ts':
      "const a = res.return / 2 // `\nimport { afterDotReturn } from '@acme/shared'\nexport const run = () => afterDotReturn(a)\n",
    'optOf.ts':
      "const b = a?.of / 2 // /*\nimport { afterOptOf } from '@acme/shared'\nexport const run = () => afterOptOf(b)\n",
  })

  const ifMemberAndPrivateField = await isolatedTsGroup({
    'dotIf.ts':
      "const a = obj.if / 2 // `\nimport { afterDotIf } from '@acme/shared'\nexport const run = () => afterDotIf(a)\n",
    'optIf.ts':
      "const b = obj?.if / 2 // /*\nimport { afterOptIf } from '@acme/shared'\nexport const run = () => afterOptIf(b)\n",
    'privateIf.ts':
      "class C { #if = 1; m() { return this.#if / 2 // `\n} }\nimport { afterPrivateIf } from '@acme/shared'\nexport const run = () => afterPrivateIf(new C())\n",
  })

  const multilineStringContinuations = await inProject(async (root) =>
    outcomeOf(
      await manifestOf(
        root,
        {
          ...WORKSPACE,
          'apps/app/src/today.ts':
            'const lf = "line1 \\\nimport { fakeLf } from \'@acme/shared\'"\nconst crlf = "line1 \\\r\nimport { fakeCrlf } from \'@acme/shared\'"\nexport const run = () => lf + crlf\n',
        },
        [
          SHARED_PAGE,
          {
            path: 'app.html',
            text: 'The app holds multiline sample text.',
            cites: ['apps/app/src/today.ts'],
          },
          API_PAGE,
        ],
      ),
      root,
    ),
  )

  // Assert
  assert.deepEqual(
    {
      nestedTemplates,
      postfixOps,
      nonNullIndexAndCall,
      memberAndDollarKeywords,
      optionalAndDollarNew,
      ifMemberAndPrivateField,
      multilineStringContinuations,
    },
    {
      nestedTemplates: refusalFor(
        'afterNestedTemplate, staticTpl, astroNestedTemplate',
      ),
      postfixOps: refusalFor('afterInc, afterDec, afterNonNullIdent'),
      nonNullIndexAndCall: refusalFor(
        'afterNonNullIndex, afterNonNullCall, afterDefaultRegex',
      ),
      memberAndDollarKeywords: refusalFor(
        'afterDotIn, afterDotNew, afterDollarIn',
      ),
      optionalAndDollarNew: refusalFor(
        'afterDollarNew, afterDotReturn, afterOptOf',
      ),
      ifMemberAndPrivateField: refusalFor(
        'afterDotIf, afterOptIf, afterPrivateIf',
      ),
      multilineStringContinuations: 'rendered',
    },
  )
})

// Value: protects=SFC `<script>` and Astro frontmatter closing-delimiter scans against `$in / 2 // </script>`, `obj.in / 2 // </script>`, `count++ / 2 // </script>`, `count! / 2 // </script>`, `export default /`/g`, LF/CRLF string line continuations (`\\\n`, `\\\r\n`), and trailing-CR Astro closing fences (`---\r`); fails_when=a false regex or broken string continuation terminates `<script>` or frontmatter early and hides a real workspace import; why_new=Cycle 0183 Part 2 OCR review findings 2, 4 + Pass 1 trailing-CR fence; seam=none (the real renderer); no_claim=HTML parser error recovery
test('SFC script and Astro frontmatter scanning handles regex-prefix edge cases, LF/CRLF string continuations, and trailing-CR fences', async () => {
  await inProject(async (root) => {
    // Arrange
    const manifest = await manifestOf(
      root,
      {
        ...WORKSPACE,
        'apps/app/src/today.ts':
          'export const today = (now: string): string => now.slice(0, 10)\n',
        'apps/app/src/RegexEdge.svelte': [
          '<script lang="ts">',
          '  const a = $in / 2 // </script>',
          '  const b = obj.in / 2 // </script>',
          '  const c = count++ / 2 // </script>',
          '  const d = x-- / 2 // </script>',
          '  const e = count! / 2 // </script>',
          '  const lf = "keep \\\n</script>"',
          "  const crlf = 'keep \\\r\n</script>'",
          '  export default /`/g',
          "  import { afterSfcEdges } from '@acme/shared'",
          '  export const run = () => afterSfcEdges(a, b, c, d, e, lf, crlf)',
          '</script>',
        ].join('\n'),
        'apps/app/src/Cont.astro':
          '---\r\nconst lf = "keep \\\n---"\r\nconst crlf = "keep \\\r\n---"\r\nconst ratio = $in / 2 // ---\r\nimport { afterAstroCont } from "@acme/shared"\r\nconst out = afterAstroCont(lf, crlf, ratio)\r\n---\r\n<p>{out}</p>\r\n',
        'apps/app/src/TrailingCr.astro':
          '---\nimport { afterTrailingCr } from "@acme/shared"\nconst out = afterTrailingCr("ok")\n---\r',
      },
      [
        SHARED_PAGE,
        {
          path: 'app.html',
          text: 'The app renders script edge components.',
          cites: [
            'apps/app/src/today.ts',
            'apps/app/src/RegexEdge.svelte',
            'apps/app/src/Cont.astro',
            'apps/app/src/TrailingCr.astro',
          ],
        },
        API_PAGE,
      ],
    )

    // Act
    const outcome = await outcomeOf(manifest, root)

    // Assert
    assert.equal(
      outcome,
      'apps/app imports @acme/shared (afterSfcEdges, afterAstroCont, afterTrailingCr), but none of its pages (app.html) names @acme/shared or packages/shared together with a function or schema that a file the page cites imports from it: on one of those pages, say what apps/app uses from @acme/shared and for what, naming that function or schema and citing a file that imports it.',
    )
  })
})

// Value: protects=linear top-level `<script>` attribute inspection in `isExecutableSfcScript` and raw-text closing of non-JS `<script>` data blocks: Astro `define:vars={{ path: "/type=json" }}`, Svelte 5 `generics="T, Type = string"`, and Vue 3.3+ `generic="T, Type = string"` stay executable, while `<script data-note="set type=module" type="application/ld+json">`, adjacent attributes without space (`lang="ts"type="application/ld+json"`), duplicate `type` attributes where the first is non-JS, external `<script src="/v.js">` fallback bodies, and non-JS `<script type="text/plain">https://example.com</script>` blocks close via raw-text matching so `//` URLs never hide following executable `<script>` blocks; fails_when=a raw regex matches `type=` inside quotes/`{...}`, reads inline fallback inside `<script src>`, or runs the JS lexer on non-JS `<script>` data; why_new=Cycle 0183 Part 2 OCR review finding 3 + Pass 1 Codex P2; seam=none (the real renderer); no_claim=runtime MIME sniffing
test('SFC script attribute scanning ignores quoted or braced type= text, rejects non-JS first type or src scripts, and closes non-JS scripts as raw text', async () => {
  const refusalFor = (names) =>
    `apps/app imports @acme/shared (${names}), but none of its pages (app.html) names @acme/shared or packages/shared together with a function or schema that a file the page cites imports from it: on one of those pages, say what apps/app uses from @acme/shared and for what, naming that function or schema and citing a file that imports it.`

  // Arrange & Act
  const executableOutcome = await inProject(async (root) =>
    outcomeOf(
      await manifestOf(
        root,
        {
          ...WORKSPACE,
          'apps/app/src/today.ts':
            'export const today = (now: string): string => now.slice(0, 10)\n',
          'apps/app/src/Vars.astro': [
            '<script define:vars={{ path: "/type=json", src: "/fake.js" }}>',
            "  import { astroVarsImport } from '@acme/shared'",
            '  astroVarsImport(path, src)',
            '</script>',
          ].join('\n'),
          'apps/app/src/Gen.svelte': [
            '<script lang="ts" generics="T, Type = string">',
            "  import { svelteGenericsImport } from '@acme/shared'",
            '  export const run = (v: T, t: Type) => svelteGenericsImport(v, t)',
            '</script>',
          ].join('\n'),
          'apps/app/src/Gen.vue': [
            '<script setup lang="ts" generic="T, Type = string">',
            "  import { vueGenericImport } from '@acme/shared'",
            '  const run = (v: T, t: Type) => vueGenericImport(v, t)',
            '</script>',
          ].join('\n'),
        },
        [
          SHARED_PAGE,
          {
            path: 'app.html',
            text: 'The app renders typed components.',
            cites: [
              'apps/app/src/today.ts',
              'apps/app/src/Vars.astro',
              'apps/app/src/Gen.svelte',
              'apps/app/src/Gen.vue',
            ],
          },
          API_PAGE,
        ],
      ),
      root,
    ),
  )

  const ignoredOutcome = await inProject(async (root) =>
    outcomeOf(
      await manifestOf(
        root,
        {
          ...WORKSPACE,
          'apps/app/src/today.ts':
            'export const today = (now: string): string => now.slice(0, 10)\n',
          'apps/app/src/Data.astro': [
            '<script data-note="set type=module" type="application/ld+json">',
            '  import { fakeNoteImport } from "@acme/shared"',
            '</script>',
            '<script lang="ts"type="application/ld+json">',
            '  import { fakeCompactImport } from "@acme/shared"',
            '</script>',
            '<script src="/v.js">',
            '  import { fakeSrcFallback } from "@acme/shared"',
            '</script>',
            '<script type="module" src="/v.js">',
            '  import { fakeModuleSrcFallback } from "@acme/shared"',
            '</script>',
            '<script type="application/ld+json" type="module">',
            '  import { fakeDuplicateType } from "@acme/shared"',
            '</script>',
          ].join('\n'),
        },
        [
          SHARED_PAGE,
          {
            path: 'app.html',
            text: 'The app embeds structured data and external scripts.',
            cites: ['apps/app/src/today.ts', 'apps/app/src/Data.astro'],
          },
          API_PAGE,
        ],
      ),
      root,
    ),
  )

  const nonJsDataFollowedByRealScript = await inProject(async (root) =>
    outcomeOf(
      await manifestOf(
        root,
        {
          ...WORKSPACE,
          'apps/app/src/today.ts':
            'export const today = (now: string): string => now.slice(0, 10)\n',
          'apps/app/src/PlainUrl.astro': [
            '<script type="text/plain">https://example.com</script>',
            '<script>import { afterPlainUrl } from "@acme/shared"; afterPlainUrl()</script>',
          ].join('\n'),
          'apps/app/src/JsonUrl.astro': [
            '<script type="application/ld+json">{"url":"https://example.com"}</script>',
            '<script>import { afterJsonUrl } from "@acme/shared"; afterJsonUrl()</script>',
          ].join('\n'),
          'apps/app/src/SrcRaw.astro': [
            '<script src="/v.js">https://example.com // unclosed</script>',
            '<script>import { afterSrcRaw } from "@acme/shared"; afterSrcRaw()</script>',
          ].join('\n'),
        },
        [
          SHARED_PAGE,
          {
            path: 'app.html',
            text: 'The app includes non-JS data blocks before client scripts.',
            cites: [
              'apps/app/src/today.ts',
              'apps/app/src/PlainUrl.astro',
              'apps/app/src/JsonUrl.astro',
              'apps/app/src/SrcRaw.astro',
            ],
          },
          API_PAGE,
        ],
      ),
      root,
    ),
  )

  const nbspWhitespaceOutcome = await inProject(async (root) =>
    outcomeOf(
      await manifestOf(
        root,
        {
          ...WORKSPACE,
          'apps/app/src/today.ts':
            'export const today = (now: string): string => now.slice(0, 10)\n',
          'apps/app/src/Nbsp.astro': [
            '<script\u00A0>import { fakeNbspTag } from "@acme/shared"</script>',
            '<script type="text/javascript\u00A0">import { fakeNbspMime } from "@acme/shared"</script>',
            '<script data-x="1"\u00A0type="application/ld+json">import { realNbspAttr } from "@acme/shared"; realNbspAttr()</script>',
          ].join('\n'),
        },
        [
          SHARED_PAGE,
          {
            path: 'app.html',
            text: 'The app tests HTML5 ASCII whitespace rules.',
            cites: ['apps/app/src/today.ts', 'apps/app/src/Nbsp.astro'],
          },
          API_PAGE,
        ],
      ),
      root,
    ),
  )

  // Assert
  assert.deepEqual(
    {
      executableOutcome,
      ignoredOutcome,
      nonJsDataFollowedByRealScript,
      nbspWhitespaceOutcome,
    },
    {
      executableOutcome: refusalFor(
        'astroVarsImport, svelteGenericsImport, vueGenericImport',
      ),
      ignoredOutcome: 'rendered',
      nonJsDataFollowedByRealScript: refusalFor(
        'afterPlainUrl, afterJsonUrl, afterSrcRaw',
      ),
      nbspWhitespaceOutcome: refusalFor('realNbspAttr'),
    },
  )
})

// Value: protects=full SFC HTML scanner parity with `componentScriptLines.ts`: RCDATA `<textarea>`/`<title>`, dotted component tags (`<Code.Example html="<script>...">`), sticky closing tags (`</b/.test(s)` right before `<script>`, `</template+b}` inside `<template>`), standalone abrupt HTML5 comments (`<!-->`, `<!--->`), SVG `<![CDATA[...]]>`, `<script>` inside `<template>` holding `"</template>"`, bare `&&`/`||` in opening tags (`{a<script && b>c}`), JS literals in Svelte/Astro `{...}` and Vue `{{...}}`, Astro `{/foo}/` regex expressions, Svelte `{/if}` closers + `{<string>"..."}` casts + `{#if /`/g}`/`{@html /`/g}` directives, Astro JSX props (`<Layout header={<div>It's fine</div>}>`, `<Badge text={<span>api/*</span>} />`), and JSX `<script>` plus apostrophes (`{ok && <p>It's fine</p>}`); fails_when=markup text produces false imports or swallows a real `<script>` block; why_new=Cycle 0183 Part 2 OCR review finding 5 + Pass 1 fixes; seam=none (the real renderer); no_claim=arbitrary malformed HTML
test('SFC HTML scanning matches componentScriptLines parity across RCDATA, dotted tags, sticky closes, comments, CDATA, and markup expressions', async () => {
  const refusalFor = (names) =>
    `apps/app imports @acme/shared (${names}), but none of its pages (app.html) names @acme/shared or packages/shared together with a function or schema that a file the page cites imports from it: on one of those pages, say what apps/app uses from @acme/shared and for what, naming that function or schema and citing a file that imports it.`

  // Arrange & Act
  const ignoredFalsePositives = await inProject(async (root) =>
    outcomeOf(
      await manifestOf(
        root,
        {
          ...WORKSPACE,
          'apps/app/src/today.ts':
            'export const today = (now: string): string => now.slice(0, 10)\n',
          'apps/app/src/Markup.astro': [
            '<textarea><script>import { fakeTextarea } from "@acme/shared"</script></textarea>',
            '<title><script>import { fakeTitle } from "@acme/shared"</script></title>',
            '<Code.Example html="<script>import { fakeDotted } from \'@acme/shared\'</script>">ok</Code.Example>',
            '<svg><![CDATA[<script>import { fakeCdata } from "@acme/shared"</script>]]></svg>',
            '<p>{ \'<script>import { fakeExprStr } from "@acme/shared"</script>\' }</p>',
            '<p>{ `<script>import { fakeExprTpl } from "@acme/shared"</script>` }</p>',
            '<p>{ /* <script>import { fakeExprComment } from "@acme/shared"</script> */ "ok" }</p>',
            '<p>{/foo}/.test(s) ? "<script>import { fakeAstroSlash } from \'@acme/shared\'</script>" : ""}</p>',
          ].join('\n'),
          'apps/app/src/Cast.svelte':
            '<p>{<string>"<script>import { fakeSvelteCast } from \'@acme/shared\'</script>"}</p>\n',
          'apps/app/src/Mustache.vue': [
            '<template>',
            '  <p>{{ "</template>" }}</p>',
            '  <p>x</template+b}</p>',
            '  <script>const close = "</template>"</script>',
            '  <script>import { fakeInTemplate } from "@acme/shared"</script>',
            '</template>',
          ].join('\n'),
        },
        [
          SHARED_PAGE,
          {
            path: 'app.html',
            text: 'The app shows documentation snippets.',
            cites: [
              'apps/app/src/today.ts',
              'apps/app/src/Markup.astro',
              'apps/app/src/Cast.svelte',
              'apps/app/src/Mustache.vue',
            ],
          },
          API_PAGE,
        ],
      ),
      root,
    ),
  )

  const realScriptsPreserved = await inProject(async (root) =>
    outcomeOf(
      await manifestOf(
        root,
        {
          ...WORKSPACE,
          'apps/app/src/today.ts':
            'export const today = (now: string): string => now.slice(0, 10)\n',
          'apps/app/src/PseudoClose.svelte': [
            'a</b/.test(s)',
            '<script>import { afterPseudoClose } from "@acme/shared"; afterPseudoClose()</script>',
          ].join('\n'),
          'apps/app/src/AbruptShort.astro':
            '<!--><script>import { afterAbruptShort } from "@acme/shared"; afterAbruptShort()</script>\n',
          'apps/app/src/AbruptDash.astro':
            '<!---><script>import { afterAbruptDash } from "@acme/shared"; afterAbruptDash()</script>\n',
        },
        [
          SHARED_PAGE,
          {
            path: 'app.html',
            text: 'The app renders markup edge cases.',
            cites: [
              'apps/app/src/today.ts',
              'apps/app/src/PseudoClose.svelte',
              'apps/app/src/AbruptShort.astro',
              'apps/app/src/AbruptDash.astro',
            ],
          },
          API_PAGE,
        ],
      ),
      root,
    ),
  )

  const logicalRegexAndAstroSlash = await inProject(async (root) =>
    outcomeOf(
      await manifestOf(
        root,
        {
          ...WORKSPACE,
          'apps/app/src/today.ts':
            'export const today = (now: string): string => now.slice(0, 10)\n',
          'apps/app/src/Logical.vue': [
            '<template><p>{a<script && b>c}</p><p>a<script || b>c</p></template>',
            '<script setup>import { afterLogicalLt } from "@acme/shared"; afterLogicalLt()</script>',
          ].join('\n'),
          'apps/app/src/MarkupRegex.astro': [
            '<p>{ /<script>/.test(x) }</p>',
            '<script>import { afterMarkupRegex } from "@acme/shared"; afterMarkupRegex()</script>',
          ].join('\n'),
          'apps/app/src/AstroSlash.astro': [
            '<p>{/foo}/.test("<!--")}</p>',
            '<script>import { afterAstroSlash } from "@acme/shared"; afterAstroSlash()</script>',
          ].join('\n'),
        },
        [
          SHARED_PAGE,
          {
            path: 'app.html',
            text: 'The app renders regex and logical expressions.',
            cites: [
              'apps/app/src/today.ts',
              'apps/app/src/Logical.vue',
              'apps/app/src/MarkupRegex.astro',
              'apps/app/src/AstroSlash.astro',
            ],
          },
          API_PAGE,
        ],
      ),
      root,
    ),
  )

  const jsxAndSvelteBlocks = await inProject(async (root) =>
    outcomeOf(
      await manifestOf(
        root,
        {
          ...WORKSPACE,
          'apps/app/src/today.ts':
            'export const today = (now: string): string => now.slice(0, 10)\n',
          'apps/app/src/Jsx.astro': [
            '<section>',
            "  {ok && <p>It's fine</p>}",
            "  {ok && /* note */ <>It's a fragment</>}",
            '  {a<script && b>c}',
            '  {ok && <script>import { jsxInlineScript } from "@acme/shared"; jsxInlineScript()</script>}',
            '</section>',
            '<script>import { afterJsxText } from "@acme/shared"; afterJsxText()</script>',
          ].join('\n'),
          'apps/app/src/Block.svelte': [
            '{#if ok}<p>a</p>{/if}<p>a/b</p> done',
            '<script>import { afterSvelteClose } from "@acme/shared"; afterSvelteClose()</script>',
          ].join('\n'),
        },
        [
          SHARED_PAGE,
          {
            path: 'app.html',
            text: 'The app renders JSX and Svelte blocks.',
            cites: [
              'apps/app/src/today.ts',
              'apps/app/src/Jsx.astro',
              'apps/app/src/Block.svelte',
            ],
          },
          API_PAGE,
        ],
      ),
      root,
    ),
  )

  const astroJsxPropsAndSvelteDirectives = await inProject(async (root) =>
    outcomeOf(
      await manifestOf(
        root,
        {
          ...WORKSPACE,
          'apps/app/src/today.ts':
            'export const today = (now: string): string => now.slice(0, 10)\n',
          'apps/app/src/Layout.astro': [
            "<Layout header={<div>It's fine</div>}>",
            '  <p>body</p>',
            '</Layout>',
            '<Badge text={<span>api/*</span>} />',
            '<script>import { afterAstroJsxProps } from "@acme/shared"; afterAstroJsxProps()</script>',
          ].join('\n'),
          'apps/app/src/SvelteIfRegex.svelte': [
            '{#if /`/g.test(s)}ok{:else if /`/g.test(t)}alt{/if}',
            '<script>import { afterSvelteIfRegex } from "@acme/shared"; afterSvelteIfRegex()</script>',
          ].join('\n'),
          'apps/app/src/SvelteHtmlRegex.svelte': [
            '{@html /`/g.source}',
            '<script>import { afterSvelteHtmlRegex } from "@acme/shared"; afterSvelteHtmlRegex()</script>',
          ].join('\n'),
        },
        [
          SHARED_PAGE,
          {
            path: 'app.html',
            text: 'The app renders Astro JSX props and Svelte regex directives.',
            cites: [
              'apps/app/src/today.ts',
              'apps/app/src/Layout.astro',
              'apps/app/src/SvelteIfRegex.svelte',
              'apps/app/src/SvelteHtmlRegex.svelte',
            ],
          },
          API_PAGE,
        ],
      ),
      root,
    ),
  )

  // Assert
  assert.deepEqual(
    {
      ignoredFalsePositives,
      realScriptsPreserved,
      logicalRegexAndAstroSlash,
      jsxAndSvelteBlocks,
      astroJsxPropsAndSvelteDirectives,
    },
    {
      ignoredFalsePositives: 'rendered',
      realScriptsPreserved: refusalFor(
        'afterPseudoClose, afterAbruptShort, afterAbruptDash',
      ),
      logicalRegexAndAstroSlash: refusalFor(
        'afterLogicalLt, afterMarkupRegex, afterAstroSlash',
      ),
      jsxAndSvelteBlocks: refusalFor(
        'jsxInlineScript, afterJsxText, afterSvelteClose',
      ),
      astroJsxPropsAndSvelteDirectives: refusalFor(
        'afterAstroJsxProps, afterSvelteIfRegex, afterSvelteHtmlRegex',
      ),
    },
  )
})

// Value: protects=publishing repositories containing adversarial lines with repeated unclosed regex character classes (`= /[` repeated to 120 KB), padded keyword + repeated `<></>` JSX fragments, and deep unmatched JSX closing tags (`<a>` x 15,000 + `</b>` x 15,000): `moduleTextOf` and SFC script/markup scanning finish in O(n) linear time without stalling; fails_when=repeated `= /[`, stale `lastTokenEnd` after `</>`, or linear `state.frames` scans trigger quadratic O(n^2) stalls; why_new=Cycle 0183 Part 2 OCR review finding 2 + Pass 1 Red Team Majors #2 and #3; seam=none (the real renderer); no_claim=a tight latency bound on heavily loaded CI runners
test('adversarial regex classes, repeated JSX fragments, and unmatched JSX close tags stay O(n) in plain TS and SFC files', async () => {
  await inProject(async (root) => {
    // Arrange
    const regexPayload = '= /['.repeat(30000)
    const repeatedFragments = `{a + ${' '.repeat(50000)}return ${'<></>'.repeat(10000)}}`
    const unmatchedCloses = `{${'<a>'.repeat(15000)}${'</b>'.repeat(15000)}}`
    const manifest = await manifestOf(
      root,
      {
        ...WORKSPACE,
        'apps/app/src/today.ts': `const a ${regexPayload}\nimport { afterTsStress } from '@acme/shared'\nexport const run = () => afterTsStress('a')\n`,
        'apps/app/src/Stress.svelte': `<script>\nconst b ${regexPayload}\nimport { afterSfcStress } from '@acme/shared'\nexport const run = () => afterSfcStress('b')\n</script>\n`,
        'apps/app/src/Stress.astro': `---\nconst c ${regexPayload}\n---\n${repeatedFragments}\n${unmatchedCloses}\n<script>import { afterAstroStress } from '@acme/shared'; afterAstroStress('c')</script>\n`,
      },
      [
        SHARED_PAGE,
        {
          path: 'app.html',
          text: 'The app scans large adversarial stress inputs.',
          cites: [
            'apps/app/src/today.ts',
            'apps/app/src/Stress.svelte',
            'apps/app/src/Stress.astro',
          ],
        },
        API_PAGE,
      ],
    )
    const started = performance.now()

    // Act
    const outcome = await outcomeOf(manifest, root)
    const elapsedMs = performance.now() - started

    // Assert
    assert.equal(
      outcome,
      'apps/app imports @acme/shared (afterTsStress, afterSfcStress, afterAstroStress), but none of its pages (app.html) names @acme/shared or packages/shared together with a function or schema that a file the page cites imports from it: on one of those pages, say what apps/app uses from @acme/shared and for what, naming that function or schema and citing a file that imports it.',
    )
    // gstack-timing-ok: separates linear O(n) scanning (tens of milliseconds across all three adversarial payloads) from quadratic O(n^2) stalls (tens of seconds); 1,000 ms leaves ample headroom on loaded runners.
    assert.ok(elapsedMs < 1000, `expected < 1000 ms, got ${elapsedMs} ms`)
  })
})

// Value: protects=single-pass `<script>` attribute classification (`<script data-preview={<span>It's ready</span>} type="text/plain">`), elimination of `2^depth` exponential reparsing on nested `<script data-a={<script ... />} />` / non-self-closing nested `<script>`, bounded Astro JSX prop recursion (`MAX_JSX_PROP_DEPTH = 32` preventing RangeError on 1,000-level `<Foo child={<Foo ... />} />`), and linear-time ASCII trimming of `type` attributes with 20,000 internal spaces; fails_when=second-pass `<script>` reparsing stalls exponentially, deep JSX prop nesting overflows the stack, or regex trimming backtracks on internal spaces; why_new=Cycle 0183 Part 2 Codex final-range findings P2 #1, P2 #3, P3 #6; seam=none (the real renderer); no_claim=tight microbenchmark bounds on loaded CI
test('single-pass script attributes, bounded JSX prop recursion, and linear MIME trimming stay fast and stack-safe in Astro', async () => {
  await inProject(async (root) => {
    // Arrange
    const wrapNested = (depth, open, leaf, close) =>
      `${open.repeat(depth)}${leaf}${close.repeat(depth)}`
    const nestedSelfClosingScripts = wrapNested(
      12,
      '<script data-a={',
      '<span />',
      '} />',
    )
    const nestedOpenScripts = wrapNested(
      12,
      '<script data-a={',
      '<span />',
      '}></script>',
    )
    const deepJsxProps = wrapNested(1000, '<Foo child={', '<Bar />', '} />')
    const wideMimeType = `text/plain${' '.repeat(20000)}x`
    const manifest = await manifestOf(
      root,
      {
        ...WORKSPACE,
        'apps/app/src/today.ts':
          'export const today = (now: string): string => now.slice(0, 10)\n',
        'apps/app/src/PreviewScript.astro': [
          "<script data-preview={<span>It's ready</span>} type=\"text/plain\">import { fakePreview } from '@acme/shared'</script>",
          '<script>import { afterPreviewScript } from "@acme/shared"; afterPreviewScript()</script>',
        ].join('\n'),
        'apps/app/src/NestedScripts.astro': [
          nestedSelfClosingScripts,
          nestedOpenScripts,
          `<script type="${wideMimeType}">import { fakeWideMime } from "@acme/shared"</script>`,
          '<script>import { afterNestedScripts } from "@acme/shared"; afterNestedScripts()</script>',
        ].join('\n'),
        'apps/app/src/DeepProps.astro': [
          deepJsxProps,
          '<script>import { afterDeepProps } from "@acme/shared"; afterDeepProps()</script>',
        ].join('\n'),
      },
      [
        SHARED_PAGE,
        {
          path: 'app.html',
          text: 'The app renders preview and deeply nested Astro components.',
          cites: [
            'apps/app/src/today.ts',
            'apps/app/src/PreviewScript.astro',
            'apps/app/src/NestedScripts.astro',
            'apps/app/src/DeepProps.astro',
          ],
        },
        API_PAGE,
      ],
    )
    const started = performance.now()

    // Act
    const outcome = await outcomeOf(manifest, root)
    const elapsedMs = performance.now() - started

    // Assert
    assert.equal(
      outcome,
      'apps/app imports @acme/shared (afterPreviewScript, afterNestedScripts, afterDeepProps), but none of its pages (app.html) names @acme/shared or packages/shared together with a function or schema that a file the page cites imports from it: on one of those pages, say what apps/app uses from @acme/shared and for what, naming that function or schema and citing a file that imports it.',
    )
    // gstack-timing-ok: separates single-pass linear scanning + two-pointer trim (tens of ms) from 2^12 exponential reparsing and regex backtracking; 1,000 ms leaves ample margin.
    assert.ok(elapsedMs < 1000, `expected < 1000 ms, got ${elapsedMs} ms`)
  })
})

// Value: protects=direct raw CRLF line continuations in JS strings, JSX self-closing tags before re-exports, separate Astro frontmatter vs client script scanning, and Astro static braced script types; fails_when=raw CRLF continuation leaks fake import, `/>` starts a regex swallowing `export ... from`, frontmatter splices into client script, or `type={"application/ld+json"}` swallows `</script>`; why_new=Cycle 0183 PR #461 CodeRabbit findings; seam=moduleStatementsOf direct scanner + renderWikiPages; no_claim=non-static runtime type expressions
test('handles raw CRLF continuations, JSX self-closing re-exports, separate Astro script blocks, and static braced script types', async () => {
  await inProject(async (root) => {
    // Arrange
    const rawCrlfSource =
      "const sample = 'before \\\r\nimport { fake } from \"@acme/shared\";';\r\nimport { realCrlf } from '@acme/shared';\r\n"
    const manifest = await manifestOf(
      root,
      {
        ...WORKSPACE,
        'apps/app/src/today.ts': "export const localToday = 'ok'\n",
        'apps/app/src/Widget.tsx':
          "export const view = <Widget {...props} />; export { runWidget } from '@acme/shared/api';\n",
        'apps/app/src/NoSplice.astro': [
          '---',
          'const load = require',
          '---',
          '<script>',
          "('@acme/shared')",
          '</script>',
          '<script type={"application/ld+json"}>',
          '{"url": "https://example.test"}',
          '</script>',
          '<script type={"module"}>',
          "import { afterJsonLd } from '@acme/shared'",
          'afterJsonLd()',
          '</script>',
        ].join('\n'),
      },
      [
        SHARED_PAGE,
        {
          path: 'app.html',
          text: 'The app renders Widget and NoSplice.',
          cites: [
            'apps/app/src/today.ts',
            'apps/app/src/Widget.tsx',
            'apps/app/src/NoSplice.astro',
          ],
        },
        API_PAGE,
      ],
    )

    // Act
    const rawStatements = moduleStatementsOf(rawCrlfSource)
    const outcome = await outcomeOf(manifest, root)

    // Assert
    assert.deepEqual(rawStatements, [
      {
        typeOnly: false,
        clause: '{ realCrlf }',
        specifier: '@acme/shared',
      },
    ])
    assert.equal(
      outcome,
      'apps/app imports @acme/shared (runWidget, afterJsonLd), but none of its pages (app.html) names @acme/shared or packages/shared together with a function or schema that a file the page cites imports from it: on one of those pages, say what apps/app uses from @acme/shared and for what, naming that function or schema and citing a file that imports it.',
    )
  })
})
