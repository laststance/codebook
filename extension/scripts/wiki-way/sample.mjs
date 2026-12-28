import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

import {
  prepareWikiStage,
  publishWiki,
} from '../../skills/codebook/publish-wiki.mjs'

/** A line as a generator writes it, longer than a page shows: the timetable of an invented ferry as one array. */
const GENERATED_LINE = `export const crossings = [${Array.from({ length: 160 }, (_unused, index) => `'${String(6 + (index % 16)).padStart(2, '0')}:${String((index * 7) % 60).padStart(2, '0')} pier ${index % 9}'`).join(', ')}]`

/** The invented project both Wikis describe: a desk that books seats on a ferry. Two of its folders are cited by no page. */
const FILES = {
  'README.md':
    '# Ferry desk\n\nBooks seats on the ferry between two piers.\n\nRun `pnpm dev` to open the desk.\n',
  'packages/desk/src/holdSeat.ts': `import { seatsLeft } from '../../fleet/src/readTimetable'

const HOLD_MINUTES = 10

export async function holdSeat(crossing, name) {
  if ((await seatsLeft(crossing)) === 0) throw new Error('full')
  return { crossing, name, until: Date.now() + HOLD_MINUTES * 60_000 }
}
`,
  'packages/desk/src/confirmPayment.ts': `export async function confirmPayment(hold, card) {
  if (Date.now() > hold.until) return { isPaid: false, reason: 'late' }
  await card.charge(hold.crossing.price)
  return { isPaid: true }
}
`,
  'packages/desk/src/DeskView.tsx': `export function DeskView({ crossings }) {
  return crossings.map(({ time }) => <button key={time}>{time}</button>)
}
`,
  'packages/fleet/src/readTimetable.ts': `import { crossings } from './generated/crossings'

export const seatsLeft = async ({ boat, taken }) => boat.seats - taken

export const readTimetable = () => crossings.map(parseCrossing)
`,
  'packages/fleet/src/generated/crossings.ts': `${GENERATED_LINE}\n`,
  'packages/fleet/src/weather.ts': `export const isStormy = (wind) => wind > 15
`,
  'tools/nightly/closeDay.ts': 'export const closeDay = () => undefined\n',
  'tools/nightly/sumTickets.ts': 'export const sumTickets = () => 0\n',
  'legacy/oldDesk.ts': 'export const oldDesk = undefined\n',
}

/** A section of a page: the id and the words of its heading, its sentence, and the file and the line it cites. */
const section = (id, heading, text, path, line) => ({
  id,
  heading,
  text,
  cites: { path, line },
})
const HOLD = ['packages/desk/src/holdSeat.ts', 5]
const PAY = ['packages/desk/src/confirmPayment.ts', 1]
const VIEW = ['packages/desk/src/DeskView.tsx', 1]
const TIMETABLE = ['packages/fleet/src/readTimetable.ts', 5]
const WEATHER = ['packages/fleet/src/weather.ts', 1]
const README = ['README.md', 5]

/** The page whose figures cite the generated line: one figure that shows it as code, and one diagram that quotes it. */
export const LONG_LINE_PAGE = 'fleet/timetable.html'
const LONG_LINE_FIGURES = {
  explainers: {
    version: 1,
    records: [
      {
        id: 'made-by-a-tool',
        kind: 'numbered-callouts',
        title: '時刻表は一行に書き出される',
        point: '道具が書いた一行を、読み込みのたびに分ける。',
        code: {
          path: 'packages/fleet/src/generated/crossings.ts',
          line: 1,
          endLine: 1,
        },
        callouts: [
          {
            line: 1,
            has: 'export const crossings',
            text: '便は時刻と桟橋の組で並ぶ。',
            inferred: '並びは時刻の順ではない。',
          },
        ],
      },
    ],
  },
  diagrams: [
    {
      id: 'reading',
      title: '時刻表が画面に出るまで',
      caption: '読み込みは一度だけ。',
      kind: 'flow',
      nodes: [
        ['file', '書き出された時刻表'],
        ['reader', 'readTimetable'],
      ].map(([id, label]) => ({
        id,
        label,
        sources: [
          {
            path: 'packages/fleet/src/generated/crossings.ts',
            line: 1,
            endLine: 1,
            quote: GENERATED_LINE,
          },
        ],
      })),
      edges: [
        {
          id: 'read',
          from: 'file',
          to: 'reader',
          label: '一便ずつ分ける',
          kind: 'call',
          sources: [
            {
              path: 'packages/fleet/src/readTimetable.ts',
              line: 5,
              endLine: 5,
              quote:
                'export const readTimetable = () => crossings.map(parseCrossing)',
            },
          ],
        },
      ],
    },
  ],
}

/** Sixteen pages in five chapters, in Japanese: more than the list of chapters shows open. */
const JAPANESE_PAGES = [
  ['はじめに', 'index.html', 'この窓口は何をするか', README],
  ['はじめに', 'first-steps.html', '手元で動かす', README],
  ['予約', 'booking/index.html', '予約が席になるまで', HOLD],
  [
    '予約',
    'booking/hold.html',
    '席を十分だけ押さえる',
    HOLD,
    'booking/index.html',
  ],
  ['予約', 'booking/pay.html', '支払いで確定する', PAY, 'booking/index.html'],
  ['予約', 'booking/cancel.html', '取り消しと返金', PAY],
  ['船と時刻', LONG_LINE_PAGE, '時刻表の読み込み', TIMETABLE],
  ['船と時刻', 'fleet/boats.html', '船と定員', TIMETABLE],
  ['船と時刻', 'fleet/weather.html', '風が強い日の欠航', WEATHER],
  ['窓口の画面', 'desk/view.html', '便を選ぶ画面', VIEW],
  ['窓口の画面', 'desk/messages.html', '客に見せる言葉', VIEW],
  ['窓口の画面', 'desk/print.html', '切符の印刷', VIEW],
  ['保守', 'care/logs.html', '記録の読み方', PAY],
  ['保守', 'care/tests.html', '変更が効いたか確かめる', README],
  ['保守', 'care/settings.html', '設定の一覧', HOLD],
  ['保守', 'care/release.html', '新しい版を出す', README],
].map(([chapter, path, title, cited, parent]) => ({
  section: chapter,
  path,
  title,
  parent,
  sections: [
    section(
      'what',
      `${title}：何のためか`,
      '客が並ぶ前に席の数を決めておくと、桟橋で断らずに済む。ふだんはこの道だけを通る。',
      ...cited,
    ),
    section(
      'how',
      '中で起きること',
      '押さえた席は十分たつと戻る。戻った席は次の客がすぐ選べる。',
      ...cited,
    ),
  ],
  // Without a citation of its own: a reader finds this section by its words alone.
  closing: ['rare', 'まれに起きること', '満席の便は選べない。'],
  ...(path === LONG_LINE_PAGE ? LONG_LINE_FIGURES : {}),
}))

/** Six pages in two chapters, in English. */
const ENGLISH_PAGES = [
  ['Booking', 'index.html', 'What the ferry desk does', README],
  ['Booking', 'hold.html', 'Holding a seat for ten minutes', HOLD],
  ['Booking', 'pay.html', 'Paying for a held seat', PAY, 'hold.html'],
  ['Boats', 'timetable.html', 'Where the timetable comes from', TIMETABLE],
  ['Boats', 'weather.html', 'When a crossing is called off', WEATHER],
  ['Boats', 'view.html', 'The screen of the desk', VIEW],
].map(([chapter, path, title, cited, parent]) => ({
  section: chapter,
  path,
  title,
  parent,
  sections: [
    section(
      'what',
      'What it is for',
      'A guest learns before they queue whether a seat is left.',
      ...cited,
    ),
  ],
  closing: ['rare', 'What rarely happens', 'A full boat takes nobody.'],
}))

/** The two Wikis of the check, each with the name of its project's folder; that of the English one is as long as names of folders get, because the header of every page shows it. */
export const WAY_WIKIS = {
  japanese: {
    folder: '渡し船の窓口',
    language: 'ja',
    pages: JAPANESE_PAGES,
  },
  english: {
    folder: 'ferry-desk-and-timetable-tools',
    language: 'en',
    pages: ENGLISH_PAGES,
  },
}

/**
 * Writes one page as the publisher takes it: the article with a link beside each sentence, its outline and its sources.
 * @param page - One of {@link JAPANESE_PAGES} or {@link ENGLISH_PAGES}.
 * @param addressOf - Answers the editor address of a line.
 * @returns The page of the manifest.
 */
function manifestPageOf({ sections, closing, ...page }, addressOf) {
  const [closingId, closingHeading, closingText] = closing
  const parts = sections.map(
    ({ id, heading, text, cites: { path, line } }) =>
      `<h2 id="${id}">${heading}</h2><p>${text} <a href="${addressOf(path, line)}">${path.split('/').at(-1)}:${line}</a></p>`,
  )
  const slots = [
    ...(page.explainers?.records ?? []).map(
      ({ id }) => `<figure data-codebook-explainer="${id}"></figure>`,
    ),
    ...(page.diagrams ?? []).map(
      ({ id }) => `<figure data-codebook-diagram="${id}"></figure>`,
    ),
  ]
  const { path, line } = sections[0].cites
  return {
    ...page,
    contentHtml: `${parts.join('')}${slots.join('')}<h2 id="${closingId}">${closingHeading}</h2><p>${closingText}</p>`,
    outline: [
      ...sections.map(({ id, heading }) => ({ id, label: heading })),
      { id: closingId, label: closingHeading },
    ],
    sources: [{ path, line }],
  }
}

/**
 * Publishes one of {@link WAY_WIKIS} with the shipped publisher into a project of its own.
 * Called by `wiki-reader-dom-qa.mjs` for the cases of `check.mjs`.
 * @param wiki - The Wiki.
 * @returns The project's root, the Wiki's folder and a `remove` that deletes the temporary folder.
 * @throws When the publisher refuses it; the temporary folder is removed first.
 * @example
 * const wiki = await publishWayWiki(WAY_WIKIS.english) // wiki.outputDirectory => '/tmp/codebook-wiki-way-x/ferry-desk-and-timetable-tools/.codebook/wiki'
 */
export async function publishWayWiki({ folder, language, pages }) {
  const temporaryFolder = await realpath(
    await mkdtemp(join(tmpdir(), 'codebook-wiki-way-')),
  )
  const remove = () => rm(temporaryFolder, { recursive: true, force: true })
  const projectRoot = join(temporaryFolder, folder)
  const outputDirectory = join(projectRoot, '.codebook', 'wiki')
  try {
    const hashes = new Map()
    for (const [path, text] of Object.entries(FILES)) {
      await mkdir(dirname(join(projectRoot, path)), { recursive: true })
      await writeFile(join(projectRoot, path), text)
      hashes.set(path, createHash('sha256').update(text).digest('hex'))
    }
    const addressOf = (path, line) =>
      `vscode://laststance.codebook/source?root=${encodeURIComponent(projectRoot)}&amp;path=${encodeURIComponent(path)}&amp;line=${line}&amp;sha256=${hashes.get(path)}`
    const { stage } = await prepareWikiStage({ projectRoot, outputDirectory })
    await writeFile(
      join(stage, 'codebook-wiki.json'),
      JSON.stringify({
        schemaVersion: 1,
        readerVersion: 2,
        repositoryRoot: projectRoot,
        language,
        generated: {
          revision: 'b7c1d2e3f4a5b6c7d8e9f0a1b2c3d4e5f6a7b8c9',
          at: '2026-12-28T09:00:00.000Z',
        },
        pages: pages.map((page) => manifestPageOf(page, addressOf)),
        assets: [],
        excludedPaths: ['dist'],
        includedSources: [...hashes].map(([path, sha256]) => ({
          path,
          sha256,
        })),
      }),
    )
    await publishWiki({ projectRoot, outputDirectory, stageDirectory: stage })
  } catch (error) {
    await remove()
    throw error
  }
  return { projectRoot, outputDirectory, remove }
}
