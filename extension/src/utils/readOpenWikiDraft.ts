import { realpath } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'

/** How far a Wiki generation came that ended before it published. */
export type OpenWikiDraft = {
  /** The absolute folder that holds the pages it wrote. */
  folder: string
  writtenCount: number
  /** `undefined` where the plan cannot be read: the written pages are then all that is known. */
  plannedCount: number | undefined
  /** When a file was last written into it (epoch milliseconds). */
  lastWriteMs: number
}

/** The part of the publisher's own module for drafts that this window uses; one implementation says for both which drafts are open. */
type WikiDraftModule = {
  openDraftsOf: (
    projectRoot: string,
    outputDirectory: string,
    baseline: string | null,
  ) => Promise<
    {
      draft: string
      written: string[]
      notWritten: string[]
      /** Why the plan cannot be read, in a sentence; `written` then names the page files that lie in the draft. */
      planProblem?: string
      lastWriteMs: number
    }[]
  >
}

/**
 * Finds the draft that an unfinished generation or update of a Wiki left behind, the one written last where several stand.
 *
 * Why: a chat can stop half way (its context is full, its credits are used up, the editor closed), and its pages and notes are still on the disk. The view tells the learner so, and the next generation goes on there instead of reading the repository again.
 * Trigger: {@link readLlmWikiViewFacts} while no Wiki is published and no run is under way, the generate command before it asks and before it words its request, and the update before it words its own. Whether its generation stopped is {@link wikiDraftRestLeftMs}'s to say.
 *
 * @param skillFolder - The extension's `skills/codebook` folder, which holds the publisher's module.
 * @param projectRoot - Canonical opened repository.
 * @param outputDirectory - Resolved Wiki folder.
 * @param publishedManifestSha256 - The hash of the published manifest, from which an update's draft was begun; `null` where no Wiki is published.
 * @returns The draft, or `undefined` where none is open or it cannot be read: a generation then begins anew, as it always did.
 * @example
 * await readOpenWikiDraft('/ext/skills/codebook', '/repo', '/repo/.codebook/wiki')
 * // => { folder: '/repo/.codebook/scratch/run-3f6c/draft', writtenCount: 7, plannedCount: 10, lastWriteMs: 1_790_000_000_000 }
 */
export async function readOpenWikiDraft(
  skillFolder: string,
  projectRoot: string,
  outputDirectory: string,
  publishedManifestSha256: string | null = null,
): Promise<OpenWikiDraft | undefined> {
  try {
    const drafts: WikiDraftModule = await import(
      pathToFileURL(join(skillFolder, 'wiki-draft.mjs')).href
    )
    // The publisher records both folders at their real place, so the comparison uses the same form.
    const [root, outputParent] = await Promise.all([
      realpath(projectRoot),
      realpath(dirname(outputDirectory)),
    ])
    const [newest] = await drafts.openDraftsOf(
      root,
      join(outputParent, basename(outputDirectory)),
      publishedManifestSha256,
    )
    return (
      newest && {
        folder: newest.draft,
        writtenCount: newest.written.length,
        plannedCount: newest.planProblem
          ? undefined
          : newest.written.length + newest.notWritten.length,
        lastWriteMs: newest.lastWriteMs,
      }
    )
  } catch {
    // A draft is a help, never a condition: whatever cannot be read here leaves the view and the start as they are without one.
    return undefined
  }
}
