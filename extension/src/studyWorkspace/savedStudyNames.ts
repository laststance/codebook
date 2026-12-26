import { SAVED_STUDY_NAMES_PER_UPDATE } from '../constants'

/** What a saved study calls itself, read from its files: the label the learner recognizes it by, and the question it answers. */
export type SavedStudyName = { label?: string; question?: string }

/** One saved study whose name is in no catalog: its key in the Learning Library, the version of the files that name it, and their reader. */
export type UnnamedStudy = {
  key: string
  version: string
  read: () => Promise<SavedStudyName>
}

/**
 * Reads the names of saved studies that no catalog holds (a browser study's archive, a test replay's learning material) in the background, so a list shows at once and gets its names after.
 *
 * One study is read at a time and once for each saved version. A study whose files cannot be read keeps the name it had, or none, never stops the others, and is asked again after {@link retryUnread}. {@link SavedReplays} owns one for its Study workspace.
 *
 * @example
 * const names = new SavedStudyNames(() => publishList())
 * names.want([{ key: 'browser:a_b', version: savedAt, read: () => nameOfArchive('a_b') }])
 * await names.settle()
 * names.nameOf('browser:a_b')?.label // => 'Adding an invoice'
 */
export class SavedStudyNames {
  private readonly known = new Map<
    string,
    SavedStudyName & { version: string }
  >()
  /** The studies whose files could not be read, each with the version that was tried. */
  private readonly unread = new Map<string, string>()
  private wanted: readonly UnnamedStudy[] = []
  private reading: Promise<void> | undefined

  /** @param changed - Told after every {@link SAVED_STUDY_NAMES_PER_UPDATE} names read and after the last one. */
  constructor(private readonly changed: () => void) {}

  /**
   * Gives the name read last for a study; called for each row of a list.
   * @param key - The study's key.
   * @returns The name, or `undefined` before its files were read and for a study that left the list.
   * @example names.nameOf('browser:a_b')?.label // => 'Adding an invoice'
   */
  nameOf(key: string): SavedStudyName | undefined {
    return this.known.get(key)
  }

  /**
   * Replaces the studies whose names are wanted and starts reading those not read yet, in the given order; called after each listing.
   * The words of a study that is no longer wanted are forgotten, so a deleted study leaves none behind.
   * @param studies - Every listed study that has files to be named by, the first to read first.
   * @example names.want(newestFirst)
   */
  want(studies: readonly UnnamedStudy[]): void {
    const listed = new Set(studies.map(({ key }) => key))
    for (const key of this.known.keys())
      if (!listed.has(key)) this.known.delete(key)
    this.wanted = studies
    this.reading ??= this.readWanted()
  }

  /** Lets {@link want} ask the studies again whose files could not be read; called before each listing from disk, so one bad moment of the disk costs no name for good. @example names.retryUnread() */
  retryUnread(): void {
    this.unread.clear()
  }

  /** Resolves once no name is being read; the Quick Pick of saved replays waits for it, within a bound. @example await names.settle() */
  async settle(): Promise<void> {
    await this.reading
  }

  /** Reads one wanted study after another until each has a name of its current version; started by {@link want}. */
  private async readWanted(): Promise<void> {
    // The first await keeps the clearing below after the assignment of this read.
    await Promise.resolve()
    let untold = 0
    try {
      for (;;) {
        const study = this.wanted.find(
          ({ key, version }) =>
            this.known.get(key)?.version !== version &&
            this.unread.get(key) !== version,
        )
        if (!study) break
        const name = await study.read().catch(() => undefined)
        // A study that cannot be read keeps its earlier name.
        if (!name) {
          this.unread.set(study.key, study.version)
          continue
        }
        // It may have been deleted meanwhile.
        if (!this.wanted.some(({ key }) => key === study.key)) continue
        this.known.set(study.key, { ...name, version: study.version })
        untold++
        if (untold === SAVED_STUDY_NAMES_PER_UPDATE) {
          untold = 0
          this.changed()
        }
      }
    } finally {
      this.reading = undefined
    }
    if (untold) this.changed()
  }
}
