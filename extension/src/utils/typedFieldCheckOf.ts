import { CdpErrorAnswer } from '../runtimeSupport/utils/cdpErrorAnswer'

import {
  FOCUS_CHANGED_REASON,
  TEXT_CHANGED_AND_LEFT_REASON,
  TEXT_CHANGED_REASON,
  TextControlRefusal,
  UNREAD_REASONS,
} from './textControlRefusal'

/** What a check after a text says of its field: whether it reads the text, `undefined` for one that could not be read. */
type FieldCheck = { passed: boolean | undefined }

/**
 * Says what the page's reason tells of a field that took a text, when the check did not simply pass.
 * Why it exists: an app may correct, cover, disable or replace a field once it has the text, and then the operation is done; a text that may have gone to another field is not. Called by {@link typedFieldCheckOf}, and by the extension's click executor for the inputs of a click.
 * @param reason - The page's reason.
 * @param isTyped - Whether the text was typed key by key, where the field itself counted each key.
 * @returns `{ passed }`: `false` for a field that reads another text, `true` for one that reads the text and only lost the focus, `undefined` for one that could not be read; nothing for a text that may have gone elsewhere and for a reason nobody expects, which end the operation.
 * @example
 * fieldCheckOf('input-obscured', false) // => { passed: undefined }
 * fieldCheckOf('input-changed-and-left', false) // => undefined
 */
export function fieldCheckOf(
  reason: string | undefined,
  isTyped: boolean,
): FieldCheck | undefined {
  if (reason === FOCUS_CHANGED_REASON) return { passed: true }
  if (reason === TEXT_CHANGED_REASON) return { passed: false }
  if (reason === TEXT_CHANGED_AND_LEFT_REASON)
    return isTyped ? { passed: false } : undefined
  return reason !== undefined && UNREAD_REASONS.has(reason)
    ? { passed: undefined }
    : undefined
}

/**
 * Says what the check after a text told of its field, when the check did not simply pass.
 *
 * Why it exists: the text arrived, so the run goes on whatever became of the field, but it may say that the field reads another text only when that was read. Suggestions may cover the field, the app may disable or replace it, and a key may lead to another page. Called by the engine's `text` operation ({@link prepareOperation}).
 * @param error - What the check threw.
 * @param isTyped - Whether the text was typed key by key.
 * @returns As {@link fieldCheckOf}; nothing for a failure nobody expects, such as a browser that does not answer, which ends the run.
 * @example
 * typedFieldCheckOf(new TextControlRefusal('… verify failed: input-obscured', 'input-obscured'), true) // => { passed: undefined }
 * typedFieldCheckOf(new Error('CDP disconnected'), true) // => undefined
 */
export function typedFieldCheckOf(
  error: unknown,
  isTyped: boolean,
): FieldCheck | undefined {
  // The browser answered, so what the call was for is gone: the field with its document.
  if (error instanceof CdpErrorAnswer) return { passed: undefined }
  return error instanceof TextControlRefusal
    ? fieldCheckOf(error.reason, isTyped)
    : undefined
}
