import type { StopIndex } from '../domainTypes'
import {
  citedSequencesOf,
  summarizeRunEvidence,
  verifyRunSeal,
} from '../nodeRunStorageParts'
import type { NodeScriptLearningMaterialContent } from '../nodeScriptLearningSchemas'
import type { NodeServerSealReason } from '../nodeServerHistorySchemas'

import { evaluateNodeScriptLearning } from './evaluateNodeScriptLearning'

/** What the store hands a profile's `summarize`. */
type ConfirmedRunSummaryInput<Header, Entry> = {
  history: {
    header: Header
    entries: readonly Entry[]
    seal?: { reasons: readonly NodeServerSealReason[] }
    status: Parameters<typeof summarizeRunEvidence>[0]['status']
    reason?: string
  }
  materialContent?: NodeScriptLearningMaterialContent
  materialRevision?: number
}

/**
 * Summarizes what a history of a confirmed run holds: its stops, what is missing, and how much of it the chat explained.
 *
 * Why it exists: a swift-test, a bash-script and a php-test history close with one `end` and are judged by the same rules; only the words of a gap are the profile's.
 * Called by {@link swiftTestStorageDescriptor}, {@link bashScriptStorageDescriptor} and {@link phpTestStorageDescriptor}.
 *
 * @param input - The verified history and its learning material.
 * @param evaluate - The profile's list of gaps, asked for a history without a seal.
 * @returns The evidence fields of the summary.
 * @example summarizeConfirmedRun(input, evaluateBashScriptCapture).captureComplete // => true
 */
export function summarizeConfirmedRun<
  Header,
  Entry extends {
    type: string
    sequence: number
    declaredStopIndex?: StopIndex
  },
>(
  input: ConfirmedRunSummaryInput<Header, Entry>,
  evaluate: (
    header: Header,
    entries: readonly Entry[],
    facts: { interrupted: boolean },
  ) => NodeServerSealReason[],
) {
  const { header, entries, seal, status, reason } = input.history
  const { materialContent, materialRevision } = input
  const interrupted = status === 'interrupted'
  return summarizeRunEvidence({
    status,
    reason,
    entries,
    reasons: seal?.reasons ?? evaluate(header, entries, { interrupted }),
    learning: evaluateNodeScriptLearning(
      entries,
      materialContent && citedSequencesOf(materialContent),
    ),
    materialContent,
    materialRevision,
  })
}

/**
 * Says whether a summary's scan keeps an entry whole: everything but output and a source whose text is there, which can be long.
 * Called through the `scanRules` of {@link swiftTestStorageDescriptor}, {@link bashScriptStorageDescriptor} and {@link phpTestStorageDescriptor}.
 * @param entry - A verified journal entry.
 * @returns `true` for an entry the summary reads.
 * @example isKeptForSummary({ type: 'output' }) // => false
 */
export function isKeptForSummary(entry: {
  type: string
  sourceUnavailable?: string
}): boolean {
  return entry.type === 'source'
    ? entry.sourceUnavailable !== undefined
    : entry.type !== 'output'
}

/**
 * Checks that a sealed history of a confirmed run holds what its seal claims, its `target` and its `end` included.
 * Called through the `verifySeal` of {@link swiftTestStorageDescriptor}, {@link bashScriptStorageDescriptor} and {@link phpTestStorageDescriptor}.
 * @param subject - How an error names the history.
 * @returns The check for the store.
 * @throws When the seal and the entries differ.
 * @example verifySeal: confirmedRunSealCheck('Bash script history')
 */
export function confirmedRunSealCheck(subject: string) {
  return ({
    seal,
    entries,
    progress,
    hasIncompleteLine,
  }: {
    seal: Parameters<typeof verifyRunSeal>[1]['seal']
    entries: readonly unknown[]
    progress: { hasEnd: boolean; hasRustTarget: boolean }
    hasIncompleteLine: boolean
  }): void =>
    verifyRunSeal(subject, {
      seal,
      entries,
      hasIncompleteLine,
      storyIsWhole: progress.hasEnd && progress.hasRustTarget,
    })
}
