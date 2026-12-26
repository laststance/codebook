import type { NodeHistoryStore } from '../nodeTestHistoryStore'
import type { NodeTestHistoryTypes } from '../nodeTestHistoryTypes'

import { FIGURES_UNREADABLE_NOTE } from './savedExplainers'

/**
 * Adds the records of its figures to a learning material a chat reads, so that a chat that revises an explanation sees what stands there and can send it back.
 * Called for the learning-material resource of every history profile. Figures that cannot be read are left out with a sentence that says so: the chat still needs the revision, and its next save would lose them without a word.
 * @param store - The history's store.
 * @param studyId - The history's study id.
 * @param material - The saved material, or undefined before the first save.
 * @returns The material, with `explainers` when it has figures, or with `explainersUnreadable` when they cannot be read.
 * @example await withFigureRecords(store, studyId, material) // => { revision: 2, content: { … }, explainers: [{ id: 'card', … }] }
 */
export async function withFigureRecords<Material extends object>(
  store: Pick<NodeHistoryStore<NodeTestHistoryTypes>, 'readSavedExplainers'>,
  studyId: string,
  material: Material | undefined,
): Promise<Material | undefined> {
  if (!material) return undefined
  try {
    const saved = await store.readSavedExplainers(studyId)
    return saved ? { ...material, explainers: saved.records } : material
  } catch {
    return { ...material, explainersUnreadable: FIGURES_UNREADABLE_NOTE }
  }
}
