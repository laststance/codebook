import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { LibraryStorage } from '../projectLibrary/libraryStorage'
import type { OutsideLooks } from '../projectLibrary/outsideLooks'
import { ProjectLibrary } from '../projectLibrary/projectLibrary'
import type { ProjectRecord } from '../projectLibrary/projectRecord'
import { sha256 } from '../runtimeSupport/utils/sha256'

const PATHS = ['/work/shop', '/work/store', '/disk/shop']
/** Every file of this one is changed after each save, so nothing that a replay cites leads to it. */
const CHANGED_PROJECT = 'songs'
const PROJECTS = ['shop (Git)', 'garden (Git)', 'notes', CHANGED_PROJECT]
/** How many steps an order has at most. */
const STEPS = 6

/** A folder on the made-up disk. What project it holds is known to the test alone. */
type Folder = {
  project: string
  /** Given again to the next folder once this one is deleted, as a Linux disk does. */
  number: number
  /** The step that made it, which no other folder has. */
  createdAt: number
  /** The first commit; absent for a project without Git. */
  commit?: string
}

/** A library as the test knows it: who saved in it, and the first commit that stood in the folder that opened it last. Nothing here is read from the record. */
type Library = {
  record?: ProjectRecord
  savedBy: readonly Folder[]
  /** Where each folder that used it stood when it was opened last, by what made the folder. */
  usedAt: ReadonlyMap<number, string>
  /** The folders whose learner said *No*, each with the path it had. */
  refusedBy: readonly string[]
  commit?: string
}

/** The disk and the editor's storage after some steps. A step makes a new one. */
type Computer = {
  standing: ReadonlyMap<string, Folder>
  libraries: ReadonlyMap<string, Library>
  /** Counts the steps, for folder ids and times. */
  clock: number
  /** What the learner did, for the message of a failure. */
  steps: readonly string[]
}

/** What a window of one folder shows. */
type Window = {
  folder: Folder
  /** The storage after the window noted its folder. */
  libraries: ReadonlyMap<string, Library>
  key: string
  /** The libraries it asks about, one after the other, when each is answered with *No*. */
  asked: readonly string[]
}

/** Gives a window the storage and the disk of a computer. Its writes stay in `libraries`. */
function surroundingsOf(
  standing: Computer['standing'],
  libraries: Map<string, Library>,
): { storage: LibraryStorage; looks: OutsideLooks } {
  const savedByIn = (key: string): readonly Folder[] =>
    libraries.get(key)?.savedBy ?? []
  return {
    storage: {
      directoryOf: (key) => key,
      readLibraries: async () =>
        [...libraries].map(([key, { record }]) => ({
          key,
          record,
          isRecordKept: false,
        })),
      holdsReplays: async (key) => savedByIn(key).length > 0,
      citesFilesOf: async (key, { path }) =>
        savedByIn(key).some(
          ({ project }) =>
            project === standing.get(path)?.project &&
            project !== CHANGED_PROJECT,
        ),
      changeRecord: async (key, change) => {
        const record = change(libraries.get(key)?.record)
        if (!record) return 'unchanged'
        libraries.set(key, {
          usedAt: new Map(),
          refusedBy: [],
          savedBy: [],
          ...libraries.get(key),
          record,
        })
        return 'written'
      },
    },
    looks: {
      folderAt: async (path) => {
        const folder = standing.get(path)
        return folder
          ? { ...identified(folder), realPath: path, isEmpty: false }
          : 'gone'
      },
      realPathOf: async (path) => path,
    },
  }
}

/** Names a folder with its path, as the learner answers for both. */
const atPath = ({ createdAt }: Folder, path: string): string =>
  `${createdAt} at ${path}`

/** Names a folder as the made-up disk does. */
const identified = ({ number, createdAt }: Folder) => ({
  device: 'disk',
  identity: { number: String(number), createdAt: String(createdAt) },
})

/** Opens the folder at a path in a new window. */
async function openWindow(
  { standing, libraries }: Computer,
  path: string,
): Promise<{ library: ProjectLibrary; libraries: Map<string, Library> }> {
  const folder = standing.get(path)!,
    { commit } = folder
  const written = new Map(libraries)
  const library = await ProjectLibrary.open(
    surroundingsOf(standing, written),
    {
      path,
      folder: identified(folder),
      commit: async () =>
        commit === undefined ? undefined : { first: commit, place: '' },
    },
    (error) => assert.fail(String(error)),
  )
  await library.noted
  const own = written.get(library.key)!
  written.set(library.key, {
    ...own,
    usedAt: new Map(own.usedAt).set(folder.createdAt, path),
    commit: commit ?? own.commit,
  })
  return { library, libraries: written }
}

/** Looks what a window of the folder at a path lists and asks about. */
async function lookInto(computer: Computer, path: string): Promise<Window> {
  const { library, libraries } = await openWindow(computer, path)
  const shown = new Map(libraries)
  const asked: string[] = []
  if (!libraries.get(library.key)!.savedBy.length)
    for (;;) {
      const moved = await library.movedProject()
      if (!moved) break
      assert.ok(!asked.includes(moved.key), 'a No is asked about again')
      asked.push(moved.key)
      await library.refuse(moved.key)
    }
  return {
    folder: computer.standing.get(path)!,
    libraries: shown,
    key: library.key,
    asked,
  }
}

/** The learner opens the folder and answers every question with the truth. */
async function answerTruly(
  computer: Computer,
  path: string,
): Promise<ReadonlyMap<string, Library>> {
  const { library, libraries } = await openWindow(computer, path)
  const folder = computer.standing.get(path)!
  for (;;) {
    const moved = await library.movedProject()
    if (!moved) return libraries
    if (
      libraries
        .get(moved.key)!
        .savedBy.every((by) => by.project === folder.project)
    ) {
      assert.equal(await library.showHere(moved.key), 'done')
      // The window starts again.
      return (await openWindow({ ...computer, libraries }, path)).libraries
    }
    await library.refuse(moved.key)
    const refused = libraries.get(moved.key)!
    libraries.set(moved.key, {
      ...refused,
      refusedBy: [...refused.refusedBy, atPath(folder, path)],
    })
  }
}

/** Gives the smallest number no standing folder has. */
function freeNumber(standing: Computer['standing']): number {
  const taken = new Set([...standing.values()].map(({ number }) => number))
  let number = 1
  while (taken.has(number)) number += 1
  return number
}

/** Makes every computer that one step leads to. */
async function nextComputers(
  computer: Computer,
  windows: ReadonlyMap<string, Window>,
): Promise<Computer[]> {
  const { standing, libraries, clock, steps } = computer
  const next: Computer[] = []
  const add = (
    step: string,
    change: Partial<Pick<Computer, 'standing' | 'libraries'>>,
  ): void => {
    next.push({
      standing,
      libraries,
      ...change,
      clock: clock + 1,
      steps: [...steps, step],
    })
  }
  /** Puts a folder at a path, or takes the one away that stands there. */
  const withFolder = (
    path: string,
    folder?: Folder,
    from = standing,
  ): ReadonlyMap<string, Folder> => {
    const changed = new Map(from)
    changed.delete(path)
    if (folder) changed.set(path, folder)
    return changed
  }
  for (const path of PATHS) {
    const folder = standing.get(path)
    const emptied = withFolder(path)
    for (const project of PROJECTS)
      add(`new ${project} at ${path}`, {
        standing: withFolder(path, {
          project,
          number: freeNumber(emptied),
          createdAt: clock,
          ...(project.endsWith('(Git)') ? { commit: project } : {}),
        }),
      })
    if (!folder) continue
    const window = windows.get(path)!
    const { key, asked } = window
    add(`delete ${path}`, { standing: emptied })
    add(`open ${path}`, { libraries: window.libraries })
    const own = window.libraries.get(key)!
    if (!own.savedBy.some(({ createdAt }) => createdAt === folder.createdAt))
      add(`save in ${path}`, {
        libraries: new Map(window.libraries).set(key, {
          ...own,
          savedBy: [...own.savedBy, folder],
        }),
      })
    if (asked.length)
      add(`answer in ${path}`, {
        libraries: await answerTruly(computer, path),
      })
    if (folder.commit)
      add(`new history in ${path}`, {
        standing: withFolder(path, { ...folder, commit: `history ${clock}` }),
      })
    for (const to of PATHS) {
      if (standing.has(to)) continue
      add(`rename ${path} to ${to}`, {
        standing: withFolder(to, folder, emptied),
      })
      add(`copy ${path} to ${to}`, {
        standing: withFolder(to, {
          ...folder,
          number: freeNumber(standing),
          createdAt: clock,
        }),
      })
    }
  }
  return next
}

/** Describes a computer with its paths in this order, so that two that differ only in names, numbers and moments read the same. */
function describeFrom(paths: readonly string[], computer: Computer): string {
  const { standing, libraries } = computer
  const names = new Map<unknown, number>()
  /** Numbers things in the order they are met. */
  const named = (value: unknown): number => {
    if (!names.has(value)) names.set(value, names.size)
    return names.get(value)!
  }
  const commitOf = (project: string, commit?: string): unknown =>
    commit === project ? 'its own' : commit && named(commit)
  const folders = paths.map((path) => {
    const folder = standing.get(path)
    return (
      folder && [
        named(folder.createdAt),
        named(`number ${folder.number}`),
        named(folder.project),
        folder.project === CHANGED_PROJECT,
        commitOf(folder.project, folder.commit),
      ]
    )
  })
  const standingIds = new Set(
    [...standing.values()].map(({ createdAt }) => createdAt),
  )
  const moments = [...libraries.values()]
    .flatMap(({ record }) => record?.folders ?? [])
    .map(({ seenAt }) => seenAt)
    .sort()
  const namedKeys = paths.map(sha256)
  const placeOf = (key: string): number => (namedKeys.indexOf(key) + 1 || 9) - 1
  return JSON.stringify([
    folders,
    [...libraries]
      .sort(([left], [right]) => placeOf(left) - placeOf(right))
      .map(([key, { record, savedBy, usedAt, refusedBy, commit }]) => [
        placeOf(key),
        savedBy
          .map(({ createdAt, project }) =>
            [
              named(project),
              project === CHANGED_PROJECT,
              standingIds.has(createdAt) ? named(createdAt) : 'gone',
            ].join(),
          )
          .sort(),
        [...usedAt].map(([id, path]) => [named(id), paths.indexOf(path)]),
        refusedBy.length,
        commit && named(commit),
        record?.folders.map(({ path, identity, seenAt }) => [
          paths.indexOf(path),
          named(Number(identity?.createdAt)),
          named(`number ${identity?.number}`),
          moments.indexOf(seenAt),
        ]),
        record?.commit && named(record.commit.first),
        record?.refusedBy?.map(({ path, identity }) => [
          paths.indexOf(path),
          named(Number(identity?.createdAt)),
        ]),
      ]),
  ])
}

/** Gives every order of some paths. */
const ordersOf = (paths: readonly string[]): string[][] =>
  paths.length < 2
    ? [[...paths]]
    : paths.flatMap((first) =>
        ordersOf(paths.filter((path) => path !== first)).map((rest) => [
          first,
          ...rest,
        ]),
      )

/** Describes a computer whatever its paths are called ({@link describeFrom}). */
const describe = (computer: Computer): string =>
  ordersOf(PATHS)
    .map((paths) => describeFrom(paths, computer))
    .sort()[0]!

/** Tells whether two first commits are known and differ: by Codebook's rules these are two projects, whatever the test knows. */
const areTwoHistories = (left?: string, right?: string): boolean =>
  left !== undefined && right !== undefined && left !== right

/** Says what the windows of a computer hide from its learner or show to the wrong one. @returns One sentence for each; none when all is well. */
function harmsOf(windows: ReadonlyMap<string, Window>): string[] {
  const harms: string[] = []
  const shownIn = [...windows.values()].map(({ key }) => key)
  for (const [path, { folder, libraries, key, asked }] of windows) {
    const listed = libraries.get(key)!.savedBy
    for (const { project } of listed)
      if (project !== folder.project)
        harms.push(`${path} (${folder.project}) lists a replay of ${project}`)
    for (const [other, library] of libraries) {
      const { savedBy, usedAt, refusedBy, commit } = library
      if (
        key === other ||
        asked.includes(other) ||
        !savedBy.length ||
        refusedBy.includes(atPath(folder, path))
      )
        continue
      const isMine = savedBy.some(
        ({ createdAt }) => createdAt === folder.createdAt,
      )
      // What another folder saved is this learner's once no window lists it any more, and where nobody can say whose it is.
      const canTell =
        folder.commit !== undefined || folder.project !== CHANGED_PROJECT
      const isLeftBehind =
        canTell &&
        !shownIn.includes(other) &&
        savedBy.some(({ project }) => project === folder.project)
      const isOfThisPath = [...usedAt.values()].includes(path)
      if (
        isMine ||
        (!listed.length &&
          !areTwoHistories(commit, folder.commit) &&
          (isLeftBehind || isOfThisPath))
      )
        harms.push(
          `${path} (${folder.project}) neither lists nor asks about a replay of ${savedBy[0]?.project}`,
        )
    }
    for (const other of asked)
      if (areTwoHistories(libraries.get(other)!.commit, folder.commit))
        harms.push(`${path} asks about a project with another first commit`)
  }
  return harms
}

// Protects: a learner whose replays are in no list and in no question after some order of renaming, copying and deleting projects, and one who sees the replays of another project.
test('after every order of six steps each saved replay is listed or asked about in its project, and in no other one', async (context) => {
  // Arrange: one second passes with every window, so it is known which folder was opened last.
  context.mock.timers.enable({ apis: ['Date'], now: 1_800_000_000_000 })
  const harms: string[] = []
  const met = new Set<string>()
  let computers: Computer[] = [
    { standing: new Map(), libraries: new Map(), clock: 1, steps: [] },
  ]

  for (let step = 0; step <= STEPS; step += 1) {
    const following: Computer[] = []
    for (const computer of computers) {
      context.mock.timers.tick(1000)

      // Act: each folder that stands is opened in a window.
      const windows = new Map<string, Window>()
      for (const path of computer.standing.keys())
        windows.set(path, await lookInto(computer, path))

      for (const harm of harmsOf(windows))
        harms.push(`${computer.steps.join(', ')}: ${harm}`)
      if (step === STEPS) continue
      for (const next of await nextComputers(computer, windows)) {
        // Two orders that end alike go on alike.
        const text = describe(next)
        if (met.has(text)) continue
        met.add(text)
        following.push(next)
      }
    }
    computers = following
  }

  // Assert
  assert.deepEqual(harms.slice(0, 5), [])
  assert.ok(met.size > 5_000, `only ${met.size} computers were met`)
})
