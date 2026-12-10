import {
  LEARNING_SUMMARY_LIMITS,
  MAX_EXPLANATION_CHARS,
  REDACTION_MASK,
} from '../constants'
import type { LearningSummary } from '../learningSummarySchemas'

import { cutToSavedTextLimit } from './cutToSavedTextLimit'
import { secretSafeTruncationSuffix } from './formatMaskedBoundedText'

/** Reference to one mutable prose field inside a cloned {@link LearningSummary}, for deterministic byte-budget shrinking. */
interface SummaryProseField {
  read: () => string
  write: (next: string) => void
}

/** Measures the serialized JSON UTF-8 byte length of one string value (quotes and escapes included). */
function serializedStringBytes(value: string): number {
  return Buffer.byteLength(JSON.stringify(value), 'utf8')
}

/** Lists every prose field of a {@link LearningSummary} in deterministic order so byte shrinking never drops structure, ids or references. */
function proseFieldsOf(summary: LearningSummary): SummaryProseField[] {
  return [
    {
      read: () => summary.question,
      write: (next): void => {
        summary.question = next
      },
    },
    {
      read: () => summary.title,
      write: (next): void => {
        summary.title = next
      },
    },
    {
      read: () => summary.summary,
      write: (next): void => {
        summary.summary = next
      },
    },
    ...summary.participants.map((participant) => ({
      read: () => participant.label,
      write: (next: string): void => {
        participant.label = next
      },
    })),
    ...summary.steps.flatMap((step) => [
      {
        read: () => step.label,
        write: (next: string): void => {
          step.label = next
        },
      },
      {
        read: () => step.explanation,
        write: (next: string): void => {
          step.explanation = next
        },
      },
    ]),
  ]
}

/** Cuts masked summary prose to `limitChars` without re-introducing a colliding truncation marker or returning an empty string when `text` is non-empty. */
function cutSummaryText(
  text: string,
  limitChars: number,
  suffix: string,
): string {
  const cut = cutToSavedTextLimit(text, limitChars, suffix)
  if (cut === '' && text.length > 0 && limitChars >= REDACTION_MASK.length)
    return REDACTION_MASK
  return cut
}

/** Shrinks one prose field strictly below its current serialized UTF-8 byte length while preserving schema non-emptiness and secret safety. */
function shrinkFieldStrictly(text: string, suffix: string): string {
  const beforeBytes = serializedStringBytes(text)
  const minChars = suffix.length > 0 ? 1 : REDACTION_MASK.length
  let limitChars = Math.max(minChars, Math.floor(text.length / 2))
  while (limitChars > minChars) {
    const candidate = cutSummaryText(text, limitChars, suffix)
    if (candidate.length > 0 && serializedStringBytes(candidate) < beforeBytes)
      return candidate
    limitChars = Math.max(minChars, Math.floor(limitChars / 2))
  }
  return cutSummaryText(text, minChars, suffix)
}

/** Shrinks the largest prose fields until the serialized {@link LearningSummary} fits {@link LEARNING_SUMMARY_LIMITS.bytes}. */
function fitSummaryByteLimit(
  summary: LearningSummary,
  suffix: string,
): LearningSummary {
  if (
    Buffer.byteLength(JSON.stringify(summary), 'utf8') <=
    LEARNING_SUMMARY_LIMITS.bytes
  )
    return summary
  const fields = proseFieldsOf(summary)
  const minChars = suffix.length > 0 ? 1 : REDACTION_MASK.length
  // Every iteration strictly shrinks the largest prose field above `minChars`, so the loop always terminates.
  while (
    Buffer.byteLength(JSON.stringify(summary), 'utf8') >
    LEARNING_SUMMARY_LIMITS.bytes
  ) {
    let largest: SummaryProseField | undefined
    let largestBytes = 0
    for (const field of fields) {
      const value = field.read()
      if (value.length <= minChars) continue
      const bytes = serializedStringBytes(value)
      if (bytes > largestBytes) {
        largest = field
        largestBytes = bytes
      }
    }
    if (!largest) break
    const next = shrinkFieldStrictly(largest.read(), suffix)
    if (serializedStringBytes(next) >= largestBytes) break
    largest.write(next)
  }
  return summary
}

/**
 * Masks the learner's secrets in the free-text fields of a learning summary and bounds every masked field to its exact schema character and byte limits.
 *
 * Why it exists: a secret equal to an enum value (`observed`) or a participant id would, when masked inside `evidence`, `from`, `to` or an id, make the saved study fail its schema, and replacing short secrets with `[masked]` can expand prose past {@link LEARNING_SUMMARY_LIMITS}. Only the question, title, summary, participant labels, step labels and step explanations hold learner-visible prose. Called by {@link captureStudy} when it saves a summary.
 * @param summary - The learning summary of a run.
 * @param maskText - Masks the secrets in one text.
 * @returns A copy whose free-text fields are masked and bounded to the schema constants; ids, references, evidence and `from`/`to` keep their bytes.
 * @example
 * maskLearningSummaryText(summary, (text) => text.replaceAll('hunter2', '[masked]'))
 */
export function maskLearningSummaryText(
  summary: LearningSummary,
  maskText: (text: string) => string,
): LearningSummary {
  const suffix = secretSafeTruncationSuffix(maskText)
  const masked: LearningSummary = {
    ...summary,
    question: cutSummaryText(
      maskText(summary.question),
      MAX_EXPLANATION_CHARS,
      suffix,
    ),
    title: cutSummaryText(
      maskText(summary.title),
      LEARNING_SUMMARY_LIMITS.titleChars,
      suffix,
    ),
    summary: cutSummaryText(
      maskText(summary.summary),
      MAX_EXPLANATION_CHARS,
      suffix,
    ),
    participants: summary.participants.map((participant) => ({
      ...participant,
      label: cutSummaryText(
        maskText(participant.label),
        LEARNING_SUMMARY_LIMITS.participantLabelChars,
        suffix,
      ),
    })),
    steps: summary.steps.map((step) => ({
      ...step,
      label: cutSummaryText(
        maskText(step.label),
        LEARNING_SUMMARY_LIMITS.stepLabelChars,
        suffix,
      ),
      explanation: cutSummaryText(
        maskText(step.explanation),
        MAX_EXPLANATION_CHARS,
        suffix,
      ),
    })),
  }
  return fitSummaryByteLimit(masked, suffix)
}
