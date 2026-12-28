import type { RepositoryAdapterReadiness } from './readRepositoryAdapterReadiness'

/** The texts of a readiness that can quote a file error or name a program. */
type ReadinessSentences = { missing: string[]; notes?: string[] }

/**
 * Words the gaps and notes of every adapter without private paths, whichever adapters the environment reports.
 *
 * Why it goes over what is there and names no adapter: a list of names here once dropped an adapter the environment had learned, so the status never told a chat of it.
 * Called by {@link StudyService.status} for `codebook_status`.
 * @param adapters - The readiness of each adapter, as the environment reported it; it stays as it is.
 * @param words - Gives a sentence without private paths.
 * @returns A copy with the same adapters, whose own sentences and those of their apps are worded so.
 * @example sanitizeAdapterReadiness(adapters, hidePaths)['vite-dev'].missing // => ["EACCES: permission denied, lstat '<workspace>/node_modules'"]
 */
export function sanitizeAdapterReadiness(
  adapters: RepositoryAdapterReadiness,
  words: (sentence: string) => string,
): RepositoryAdapterReadiness {
  const worded = structuredClone(adapters)
  const readinesses: (
    (ReadinessSentences & { packages?: ReadinessSentences[] }) | undefined
  )[] = Object.values(worded)
  for (const readiness of readinesses) {
    if (!readiness) continue
    // An app below the root is a folder of the repository, whose gaps can quote a file error too.
    for (const holder of [readiness, ...(readiness.packages ?? [])]) {
      holder.missing = holder.missing.map(words)
      if (holder.notes) holder.notes = holder.notes.map(words)
    }
  }
  return worded
}
