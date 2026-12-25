import {
  NOT_RECORDED,
  type FigureCell,
  type SavedFigure,
} from './resolveExplainer'

/** Writes one value as {@link drawnFigureOf} tells it. @example drawnCellOf('i', { text: '2', scope: 'Locals' }) // => 'i = 2' */
const drawnCellOf = (name: string, cell: FigureCell): string =>
  `${name} = ${'isGap' in cell ? NOT_RECORDED : cell.text}`

/**
 * Says in plain text what a figure shows, for the answer to the chat that saved it: only there can the author see whether the sentences fit the recorded values.
 * Called by {@link StudyService.explainNodeHistory} for each figure of a save.
 * @param figure - The figure with the values Codebook read.
 * @returns Its id and one line for each row or step.
 * @example drawnFigureOf(figure) // => { id: 'card', shows: ['stop 18 (called): text x = 820; card x = Not recorded at this moment'] }
 */
export function drawnFigureOf(figure: SavedFigure): {
  id: string
  shows: string[]
} {
  if (figure.kind === 'notice') return { id: figure.id, shows: [figure.notice] }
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
