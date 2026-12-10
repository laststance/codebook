import {
  canonicalInspectionKey,
  type DeclaredInspectionSpec,
} from './format28Fields'
import { maskLearnerSecretText } from './maskLearnerSecretText'

/**
 * Projects `ExplanationReceipt.valuePaths` against current learner secrets so any cited key whose path matches a secret is returned as its snapshot-scoped `inspection:<index>` alias.
 * Why it exists: both a fresh `codebook_explain` receipt and a cached idempotent retry receipt must hide a declared inspection path that became a learner secret while staying copyable into `codebook_explain`. Called by {@link StudyService.explain}.
 * @param receipt - The canonical explanation receipt.
 * @param stopInspections - Declared inspections of the explained snapshot's stop.
 * @param secrets - Active learner secrets at receipt return time.
 * @returns A receipt whose colliding `valuePaths` entries are replaced by `inspection:<index>`.
 * @example
 * projectExplanationReceipt({ explanationUri: 'codebook://…', valuePaths: ['value:debugLabel'] }, [{ mode: 'value', path: 'debugLabel' }], new Set(['debugLabel'])).valuePaths
 * // => ['inspection:0']
 */
export function projectExplanationReceipt<
  Receipt extends { explanationUri: string; valuePaths: string[] },
>(
  receipt: Receipt,
  stopInspections: readonly DeclaredInspectionSpec[] | undefined,
  secrets: ReadonlySet<string>,
): Receipt {
  if (secrets.size === 0 || !stopInspections?.length) return receipt
  let didChange = false
  const projected = receipt.valuePaths.map((path) => {
    if (maskLearnerSecretText(path, secrets) === path) return path
    const index = stopInspections.findIndex(
      (inspection) => canonicalInspectionKey(inspection) === path,
    )
    if (index < 0) return path
    didChange = true
    return `inspection:${index}`
  })
  return didChange ? { ...receipt, valuePaths: projected } : receipt
}
