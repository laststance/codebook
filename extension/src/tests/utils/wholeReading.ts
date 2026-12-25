import type { WikiAnswer } from '../../utils/answerDeepWikiQuestion'

/**
 * What an answer says about its reading when the model saw every line it needed, for the tests of the reader whose answers a test writes itself.
 * @example const answer = { answer: 'Yes.', citations: [], ...WHOLE_READING }
 */
export const WHOLE_READING: Pick<
  WikiAnswer,
  'sourceChanged' | 'readSources' | 'notSeen'
> = {
  sourceChanged: false,
  readSources: [],
  notSeen: {
    names: [],
    withheldNames: [],
    changedPaths: [],
    droppedMarks: 0,
  },
}
