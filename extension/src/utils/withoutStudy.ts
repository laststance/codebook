import type { StudyId } from '../domainTypes'

/**
 * Lets go of something that names a saved study once that study was removed; called by {@link StudyWorkspace} for its held archives and its Save learning replay state, and by {@link withoutStudyReferences} for the ledger's repository return.
 * @param held - What the reader holds, named by its study through `id` or `studyId`.
 * @param studyId - The study that was removed.
 * @returns `undefined` when `held` belongs to that study, otherwise `held` unchanged.
 * @example
 * withoutStudy({ id: 'a_b' }, 'a_b')      // => undefined
 * withoutStudy({ studyId: 'a_c' }, 'a_b') // => { studyId: 'a_c' }
 * withoutStudy(undefined, 'a_b')          // => undefined
 */
export function withoutStudy<
  Held extends { id: string } | { studyId: StudyId },
>(held: Held | undefined, studyId: StudyId): Held | undefined {
  if (!held) return undefined
  return ('id' in held ? held.id : held.studyId) === studyId ? undefined : held
}
