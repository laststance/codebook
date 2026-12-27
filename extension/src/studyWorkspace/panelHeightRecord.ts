import { z } from 'zod'

import {
  PANEL_HEIGHT_TOLERANCE_PX,
  RAISE_BOTTOM_PANEL_COMMAND,
} from '../constants'

/** The height a replay's bottom panel gets back, for this window and the one after a reload. */
export const panelHeightRecordSchema = z.strictObject({
  /** How high the strip was before Codebook changed it. */
  beforePx: z.number().positive(),
  /** How high it was after the last step: the proof that the height is still Codebook's. */
  setPx: z.number().positive(),
  /** How many steps lead back. */
  steps: z.number().int().positive(),
  /** Whether the steps back were sent already and no height proved them yet: they are never sent twice unless the panel is seen at `setPx` again. */
  isSentBack: z.boolean().optional(),
})
export type PanelHeightRecord = z.infer<typeof panelHeightRecordSchema>

/** One command of a batch; with its argument where it takes one. */
export type EditorCommand = string | { command: string; args: unknown }

/** Says whether two readings are one height. @example isSameHeight(138, 139) // => true */
export function isSameHeight(left: number, right: number): boolean {
  return Math.abs(left - right) <= PANEL_HEIGHT_TOLERANCE_PX
}

/** Says whether a reading is above another one by more than the editor's rounding. @example isHigher(139, 138) // => false */
export function isHigher(left: number, right: number): boolean {
  return left - right > PANEL_HEIGHT_TOLERANCE_PX
}

/** Names the commands that give a number of steps back. @example stepsBack(2).length // => 2 */
export function stepsBack(steps: number): string[] {
  return Array.from({ length: steps }, () => RAISE_BOTTOM_PANEL_COMMAND)
}
