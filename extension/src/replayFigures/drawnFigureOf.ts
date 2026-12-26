import {
  NOT_RECORDED,
  type FigureCell,
  type SavedFigure,
} from './resolveExplainer'
import { SHOWN_VALUE_CHARS, startOfText } from './startOfText'

/**
 * Says in plain text what a figure shows, for the answer to the chat that saved it: only there can the author see whether the sentences fit the recorded values.
 * Called by {@link StudyService.explainNodeHistory} for each figure of a save.
 * @param figure - The figure with the whole values Codebook read.
 * @param maskText - Masks what the learner typed as a secret ({@link StudyService.maskLearnerSecretsInText}). It runs on each whole value before the value is cut: the mask of the finished answer would not find a secret that lies across the cut.
 * @returns Its id and one line for each row or step.
 * @example drawnFigureOf(figure, maskText) // => { id: 'card', shows: ['stop 18 (called): text x = 820; card x = Not recorded at this moment'] }
 */
export function drawnFigureOf(
  figure: SavedFigure,
  maskText: (text: string) => string,
): {
  id: string
  shows: string[]
} {
  if (figure.kind === 'notice') return { id: figure.id, shows: [figure.notice] }
  const most = SHOWN_VALUE_CHARS[figure.kind]
  const drawnCellOf = (name: string, cell: FigureCell): string =>
    `${name} = ${'isGap' in cell ? NOT_RECORDED : startOfText(maskText(cell.text), most)}`
  if (figure.kind === 'carry')
    return {
      id: figure.id,
      shows: figure.steps.map(
        ({ stop, label, fact, cell }) =>
          `stop ${stop} (${label}): ${drawnCellOf(fact, cell)}`,
      ),
    }
  return {
    id: figure.id,
    shows: figure.rows.map(({ stop, label, cells }) => {
      const values = cells.map((cell, index) =>
        drawnCellOf(figure.columns[index]?.label ?? '', cell),
      )
      return `stop ${stop}${label === undefined ? '' : ` (${label})`}: ${values.join('; ')}`
    }),
  }
}
