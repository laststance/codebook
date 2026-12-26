import type { BashStopDoubt } from '../bashSourceReads'

/** Why a stop is not certain, as the end of a sentence that names it. */
const DOUBTS: Readonly<Record<BashStopDoubt, string>> = {
  'text-changed':
    'the file changed after Codebook read it for this run, so the text in it may differ from what Bash ran',
  'two-files':
    'the script read two files, or two versions of one, under the same name, and Bash does not say which of them ran',
  'which-file':
    'another file may have been read under the name Bash gives (a relative name means another file in another folder, and nobody sees what a trap handler reads), and Codebook did not see which one Bash read',
  'read-unseen':
    'Codebook has no file that is proven to be the one Bash read under this name (it may have been gone right after the read), so it cannot say which text ran',
  'other-command':
    "the command that ran under this line's number may be another one, because Bash numbers the code of an eval, of a trap handler, and of a $( … ) or <( … ) of several lines by other lines of the script",
}

/**
 * Says why Codebook could not show a stop for certain. Whether its line ran is not known, so the sentence does not say it did.
 * Called for a declared stop by {@link projectBashScriptState} and {@link describeBashScriptEndRegion}, and by {@link BashDebugServer} for the Debug Console.
 * @param place - The stop or breakpoint, as the sentence begins.
 * @param doubt - What could not be proven.
 * @returns A whole sentence.
 * @example describeBashStopDoubt('Stop 2', 'text-changed') // => 'Stop 2 could not be shown for certain: the file changed after …'
 */
export function describeBashStopDoubt(
  place: string,
  doubt: BashStopDoubt,
): string {
  return `${place} could not be shown for certain: ${DOUBTS[doubt]}.`
}
