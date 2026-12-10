import { REDACTION_MASK } from '../constants'

import {
  canonicalInspectionKey,
  parseInspectionIndexRef,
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
/** Projects one receipt `valuePath` entry against `secrets`, keeping validated `inspection:<index>` tokens idempotent and falling back to masking if no safe alias exists. */
function projectReceiptPath(
  path: string,
  stopInspections: readonly DeclaredInspectionSpec[] | undefined,
  secrets: ReadonlySet<string>,
): string {
  if (parseInspectionIndexRef(path) !== undefined)
    return secrets.has(path) ? REDACTION_MASK : path
  const masked = maskLearnerSecretText(path, secrets)
  if (masked === path) return path
  const index = stopInspections
    ? stopInspections.findIndex(
        (inspection) => canonicalInspectionKey(inspection) === path,
      )
    : -1
  if (index >= 0) {
    const alias = `inspection:${index}`
    if (!secrets.has(alias)) return alias
  }
  return masked
}

export function projectExplanationReceipt<
  Receipt extends { explanationUri: string; valuePaths: string[] },
>(
  receipt: Receipt,
  stopInspections: readonly DeclaredInspectionSpec[] | undefined,
  secrets: ReadonlySet<string>,
): Receipt {
  if (secrets.size === 0) return receipt
  let didChange = false
  const projected = receipt.valuePaths.map((path) => {
    const next = projectReceiptPath(path, stopInspections, secrets)
    if (next !== path) didChange = true
    return next
  })
  return didChange ? { ...receipt, valuePaths: projected } : receipt
}
