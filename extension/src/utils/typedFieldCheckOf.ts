import { CdpErrorAnswer } from '../runtimeSupport/utils/cdpErrorAnswer'

import {
  FOCUS_CHANGED_REASON,
  TEXT_CHANGED_REASON,
  TextControlRefusal,
} from './textControlRefusal'

/**
 * Says what the check after a text that was typed key by key told of its field, when the check did not simply pass.
 *
 * Why it exists: every key arrived, so the run goes on whatever became of the field, but it may say that the field reads another text only when that was read. Suggestions may cover the field after the last key, the app may disable or replace it, and the key may lead to another page. Called by the engine's `text` operation ({@link prepareOperation}).
 * @param error - What the check threw.
 * @returns `{ passed }`: `false` for a field that read another text, `true` for one that reads the text and only lost the focus, `undefined` for one that could not be read; nothing for a failure nobody expects, such as a browser that does not answer, which ends the run.
 * @example
 * typedFieldCheckOf(new TextControlRefusal('… verify failed: input-obscured', 'input-obscured')) // => { passed: undefined }
 * typedFieldCheckOf(new Error('CDP disconnected')) // => undefined
 */
export function typedFieldCheckOf(
  error: unknown,
): { passed: boolean | undefined } | undefined {
  // The browser answered, so what the call was for is gone: the field with its document.
  if (error instanceof CdpErrorAnswer) return { passed: undefined }
  if (!(error instanceof TextControlRefusal) || error.reason === undefined)
    return undefined
  if (error.reason === TEXT_CHANGED_REASON) return { passed: false }
  return { passed: error.reason === FOCUS_CHANGED_REASON ? true : undefined }
}
