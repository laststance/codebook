import type { NodeHistoryStore } from '../nodeTestHistoryStore'
import type { NodeTestHistoryTypes } from '../nodeTestHistoryTypes'

/**
 * Adds the records of its figures to a learning material a chat reads, so that a chat that revises an explanation sees what stands there and can send it back.
 * Called for the learning-material resource of every history profile. Figures that cannot be read are left out: the chat still needs the revision.
 * @param store - The history's store.
 * @param studyId - The history's study id.
 * @param material - The saved material, or undefined before the first save.
 * @returns The material, with `explainers` when it has figures.
 * @example await withFigureRecords(store, studyId, material) // => { revision: 2, content: { … }, explainers: [{ id: 'card', … }] }
 */
export async function withFigureRecords<Material extends object>(
  store: Pick<NodeHistoryStore<NodeTestHistoryTypes>, 'readSavedExplainers'>,
  studyId: string,
  material: Material | undefined,
): Promise<Material | undefined> {
  if (!material) return undefined
  const saved = await store.readSavedExplainers(studyId).catch(() => undefined)
  return saved ? { ...material, explainers: saved.records } : material
}
