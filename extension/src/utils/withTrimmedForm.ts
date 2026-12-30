import { SECRET_FRAME_VALUE_COPY_MIN_CHARS } from '../constants'

/**
 * Gives the forms in which a value that the learner typed can come up again: as typed, and without the space that was pasted with it, since an extension often trims it.
 * Why the bound: a form of one or two characters would hide those letters in every answer.
 * Called by the service, which hides both for its lifetime, and by the run for its own texts.
 * @param value - What the learner typed.
 * @returns One or two forms.
 * @example withTrimmedForm('hunter2-token ') // => ['hunter2-token ', 'hunter2-token']
 */
export function withTrimmedForm(value: string): string[] {
  const trimmed = value.trim()
  return trimmed === value || trimmed.length < SECRET_FRAME_VALUE_COPY_MIN_CHARS
    ? [value]
    : [value, trimmed]
}
