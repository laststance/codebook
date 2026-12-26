/** Matches the name of an option where a word begins, also behind an opening quote or bracket: `--delete-all`, `-rf`, `-O2`, `-delete`. A longer word behind one dash counts only when it is letters: a random value can begin with a dash. */
const OPTION_NAME =
  /(?<=\s["'`([{]*|["'],\s*["'])(--[A-Za-z0-9][\w.-]*|-\w{1,3}(?![\w-])|-[A-Za-z]+(?:-[A-Za-z]+)*(?![\w-]))/

/**
 * Splits an argument at the names of the options in it. An argument can hold a whole command, and what the learner allows depends on its options, so none of them may disappear with a secret beside it.
 * Called by {@link secretArgumentValues}, which never takes such a name for a part of a secret, and by {@link formatCliArgsForModal}, which shows each as it is.
 * @param text - The argument, or a part of it that begins where a word begins.
 * @returns The parts in order: at even places what stands between, at odd places a name; joined they are the text.
 * @example splitAtOptionNames('run --token abc -v') // => ['run ', '--token', ' abc ', '-v', '']
 */
export function splitAtOptionNames(text: string): string[] {
  // The blank lets a name at the very start begin a word like any other.
  const [first = '', ...rest] = ` ${text}`.split(OPTION_NAME)
  return [first.slice(1), ...rest]
}
