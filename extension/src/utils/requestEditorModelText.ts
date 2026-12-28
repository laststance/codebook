import type * as vscode from 'vscode'

import {
  WIKI_ANSWER_LIMIT_CHARS,
  WIKI_MODEL_SILENCE_LIMIT_MS,
} from '../constants'

/** Waits for the next chunk of an answer that has begun, within the limit of its silence. Called by {@link requestEditorModelText}. @throws When the model stays silent. */
async function nextWithin<Value>(next: Promise<Value>): Promise<Value> {
  let limit: NodeJS.Timeout | undefined
  try {
    return await Promise.race([
      next,
      new Promise<never>((_resolve, reject) => {
        limit = setTimeout(
          () =>
            reject(
              new Error(
                `The editor model wrote nothing more for ${WIKI_MODEL_SILENCE_LIMIT_MS / 1_000} seconds. Ask again or choose another model.`,
              ),
            ),
          WIKI_MODEL_SILENCE_LIMIT_MS,
        )
      }),
    ])
  } finally {
    clearTimeout(limit)
  }
}

/**
 * Asks the editor's model and reads its answer as it is written.
 *
 * Why the limit starts with the first chunk: before it the editor may ask the learner for consent, which takes as long as it takes; the whole question has its own limit.
 * Called by {@link answerDeepWikiQuestion} for each request of a question in VS Code.
 *
 * @param model - The editor's model.
 * @param message - The request.
 * @param cancellationToken - Ends the request when the question is stopped.
 * @param onText - Takes the whole text so far, each time more of it came.
 * @returns The whole text; of one longer than {@link WIKI_ANSWER_LIMIT_CHARS} characters only the beginning, which is longer than that by what came last.
 * @throws When the model fails or stays silent after it began.
 * @example await requestEditorModelText(model, LanguageModelChatMessage.User('Question: …'), token, (text) => show(text))
 */
export async function requestEditorModelText(
  model: Pick<vscode.LanguageModelChat, 'sendRequest'>,
  message: vscode.LanguageModelChatMessage,
  cancellationToken: vscode.CancellationToken | undefined,
  onText: (text: string) => void,
): Promise<string> {
  const response = await model.sendRequest([message], {}, cancellationToken)
  const chunks = response.text[Symbol.asyncIterator]()
  let text = ''
  for (
    let chunk = await chunks.next();
    !chunk.done;
    chunk = await nextWithin(chunks.next())
  ) {
    text += chunk.value
    onText(text)
    // The rest is not waited for; what came is shown, and says that it was cut.
    if (text.length > WIKI_ANSWER_LIMIT_CHARS) {
      void chunks.return?.()
      break
    }
  }
  return text
}
