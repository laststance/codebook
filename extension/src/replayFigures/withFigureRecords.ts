import type { StudyId } from '../domainTypes'
import type { NodeHistoryStore } from '../nodeTestHistoryStore'
import type { NodeTestHistoryTypes } from '../nodeTestHistoryTypes'

import { FIGURES_UNREADABLE_NOTE, type SavedRecord } from './savedExplainers'

/**
 * Reads the learning material a chat asks for with the records of its figures, both of one revision, so that a chat that revises an explanation sees what stands there and can send it back.
 * Called for the learning-material resource of every history profile. A save can land between the two reads; both are then read once more. Figures that still belong to another revision, or that cannot be read, are left out with a sentence that says so: the chat still needs the revision, and its next save would lose them without a word.
 * @param store - The history's store.
 * @param studyId - The history's study id.
 * @param readMaterial - Reads the saved material as the resource answers it; undefined before the first save.
 * @returns The material, with `explainers` when it has figures, or with `explainersUnreadable` when they cannot be read.
 * @throws What `readMaterial` throws.
 * @example await withFigureRecords(store, studyId, () => store.readLearningMaterial(studyId)) // => { revision: 2, content: { … }, explainers: [{ id: 'card', … }] }
 */
export async function withFigureRecords<Material extends { revision: number }>(
  store: Pick<NodeHistoryStore<NodeTestHistoryTypes>, 'readSavedExplainers'>,
  studyId: StudyId,
  readMaterial: () => Promise<Material | undefined>,
): Promise<
  | (Material & {
      explainers?: readonly SavedRecord[]
      explainersUnreadable?: string
    })
  | undefined
> {
  /** Reads both once; `isOvertaken` when the figures of another revision stand there by now. */
  const readBoth = async () => {
    const material = await readMaterial()
    if (!material) return { material }
    try {
      const saved = await store.readSavedExplainers(studyId, material.revision)
      return { material, saved, isOvertaken: saved === undefined }
    } catch {
      return { material }
    }
  }
  const first = await readBoth()
  const { material, saved } = first.isOvertaken ? await readBoth() : first
  if (!material) return undefined
  if (!saved)
    return { ...material, explainersUnreadable: FIGURES_UNREADABLE_NOTE }
  return saved.records.length > 0
    ? { ...material, explainers: saved.records }
    : material
}
