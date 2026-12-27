import * as vscode from 'vscode'

import {
  SUMMARY_PART_DEFAULT_SHARE,
  SUMMARY_PLACEMENT_ANSWERED_KEY,
  SUMMARY_PLACES,
  SUMMARY_PLACE_KEY,
  SUMMARY_SHARE_KEY,
} from '../constants'

import { summaryShareSchema } from './summaryPartMessages'
import type { WorkspaceContext } from './support'

/** Where the Learning summary stands in Cursor. */
export type SummaryPlace = (typeof SUMMARY_PLACES)[keyof typeof SUMMARY_PLACES]

/** The rows of the list {@link SummaryPlaceChoice.ask} shows. */
const PLACE_ROWS: (vscode.QuickPickItem & { place: SummaryPlace })[] = [
  {
    label: 'Below the application',
    description: 'In the Application pane',
    place: SUMMARY_PLACES.pane,
  },
  {
    label: 'In a view of its own…',
    description: 'Choose its place in the next list',
    place: SUMMARY_PLACES.view,
  },
]

/**
 * Keeps where the learner wants the Learning summary in Cursor, and how much of the Application pane it takes; {@link SummarySurfaces} asks it.
 *
 * Why a choice of Codebook's own: the editor tells an extension nothing about where a view stands, so a view the learner moved cannot be found out later.
 *
 * @example
 * new SummaryPlaceChoice(host).place() // => 'pane' in a profile that chose nothing
 */
export class SummaryPlaceChoice {
  constructor(private readonly host: { readonly context: WorkspaceContext }) {}

  /**
   * Names the learner's place for the summary.
   * @returns
   * - What the learner chose in this profile
   * - `'view'` in a workspace where they took the step of an earlier release, which opened the editor's Move View list: nobody can tell whether they moved the view there or closed the list, so the view stays
   * - `'pane'` otherwise
   * @example choice.place() // => 'pane'
   */
  place(): SummaryPlace {
    const chosen =
      this.host.context.globalState?.get<unknown>(SUMMARY_PLACE_KEY)
    if (chosen === SUMMARY_PLACES.pane || chosen === SUMMARY_PLACES.view)
      return chosen
    return this.host.context.workspaceState.get<boolean>(
      SUMMARY_PLACEMENT_ANSWERED_KEY,
    )
      ? SUMMARY_PLACES.view
      : SUMMARY_PLACES.pane
  }

  /** Keeps the learner's place for every window of this profile. @example await choice.keep('view') */
  async keep(place: SummaryPlace): Promise<void> {
    await this.host.context.globalState?.update(SUMMARY_PLACE_KEY, place)
  }

  /** Asks the learner for the place. @returns The place, or `undefined` when they closed the list. @example await choice.ask() // => 'view' */
  async ask(): Promise<SummaryPlace | undefined> {
    const row = await vscode.window.showQuickPick(PLACE_ROWS, {
      title: 'Move Learning Summary',
      placeHolder: 'Where should the Learning summary stand during a replay?',
    })
    return row?.place
  }

  /** Reads the summary's share of the pane's height; a value nobody can use reads as none. @example choice.share() // => 0.5 */
  share(): number {
    const kept = summaryShareSchema.safeParse(
      this.host.context.globalState?.get<unknown>(SUMMARY_SHARE_KEY),
    )
    return kept.success ? kept.data : SUMMARY_PART_DEFAULT_SHARE
  }

  /** Keeps the share the learner gave the summary with the divider. @example await choice.keepShare(0.6) */
  async keepShare(share: number): Promise<void> {
    await this.host.context.globalState?.update(SUMMARY_SHARE_KEY, share)
  }
}
