import { tellCarry } from './carry'
import type { MaskText } from './figureViews'
import { tellFlowDots } from './flowDots'
import { tellOperationStateChain } from './operationStateChain'
import { tellPlaceYourBets, type ExplanationWords } from './placeYourBets'
import type { DrawnFigure, SavedFigure } from './resolveExplainer'
import { tellScenarioSwitch } from './scenarioSwitch'
import { tellStateMachineReplay } from './stateMachineReplay'
import { tellTraceTable } from './traceTable'

/** Tells a figure in plain lines, by its kind. Called by {@link drawnFigureOf}. @example linesOf(figure, maskText) // => ['stop 18 (called): text x = 820'] */
function linesOf(
  figure: DrawnFigure,
  maskText: MaskText,
  explanation: ExplanationWords | undefined,
): string[] {
  switch (figure.kind) {
    case 'trace-table':
      return tellTraceTable(figure, maskText)
    case 'carry':
      return tellCarry(figure, maskText)
    case 'state-machine-replay':
      return tellStateMachineReplay(figure, maskText)
    case 'place-your-bets':
      return tellPlaceYourBets(figure, explanation)
    case 'scenario-switch':
      return tellScenarioSwitch(figure, maskText)
    case 'operation-state-chain':
      return tellOperationStateChain(figure, maskText)
    case 'flow-dots':
      return tellFlowDots(figure)
  }
}
/**
 * Says in plain text what a figure shows, for the answer to the chat that saved it: only there can the author see whether the sentences fit the recorded values.
 * Called by {@link StudyService.explainNodeHistory} and {@link figuresOfSummary} for each figure of a save.
 * @param figure - The figure with the whole values Codebook read.
 * @param maskText - What hides a secret of the learner in each whole value ({@link MaskText}).
 * @param explanation - The title and the question of the explanation the figure is saved with, for a guess whose answer they give away ({@link tellPlaceYourBets}).
 * @returns Its id and one line for each row or step.
 * @example drawnFigureOf(figure, maskText) // => { id: 'card', shows: ['stop 18 (called): text x = 820; card x = Not recorded at this moment'] }
 */
export const drawnFigureOf = (
  figure: SavedFigure,
  maskText: MaskText,
  explanation?: ExplanationWords,
): { id: string; shows: string[] } => ({
  id: figure.id,
  // A value that is never cut, such as a state, is masked in its finished line.
  shows: (figure.kind === 'notice'
    ? [figure.notice]
    : linesOf(figure, maskText, explanation)
  ).map(maskText),
})
