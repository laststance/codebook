import { REDACTION_MASK } from '../constants'

import { isSecretName, type SecretNameTest } from './isSecretName'
import { maskFactStringBy } from './maskFactString'

/** The quotes the shape rules read a text between. */
const QUOTES = ["'", '"', '`'] as const
/** Stands for a backtick while a text that holds all three quotes is judged; Unicode gives this character no meaning, so a program's text does not hold it. */
const BACKTICK_STAND_IN = '\ufdd0'

/**
 * Hides the credentials a text's shape gives away, and only then writes the text as its language does.
 *
 * Why it exists: a debugger of Codebook's own shows one text live, in the chat and in the replay, and the saved one is judged by its shape again. Judged live as well, all three read the same. The text is judged before its escapes are written: in `\"password\":` or `\\"` no rule finds the end of a name or a value.
 * Called for each text of a paused PHP ({@link shownPhpValue}) and of a paused Bash script ({@link BashStopValues}), after the run's own secrets were hidden.
 *
 * @param text - The program's own text.
 * @param write - Writes a text with the quotes and escapes of its language.
 * @param namesSecret - Says which names of the language hide a value ({@link isSecretPhpName}).
 * @returns The written text, or {@link REDACTION_MASK} alone where the whole text is a credential.
 * @example writtenWithoutCredentials('{"password":"opaque-77","total":3}', JSON.stringify) // => '"{\\"password\\":[masked],\\"total\\":3}"'
 * @example writtenWithoutCredentials('sid=k9x2m4; theme=dark', JSON.stringify) // => '[masked]'
 */
export function writtenWithoutCredentials(
  text: string,
  write: (text: string) => string,
  namesSecret: SecretNameTest = isSecretName,
): string {
  const freeQuote = QUOTES.find((quote) => !text.includes(quote))
  // Between quotes the rules know the text for one of the program, in which a word and a colon are prose.
  const quote = freeQuote ?? '`'
  const readable =
    freeQuote === undefined ? text.replaceAll('`', BACKTICK_STAND_IN) : text
  const judged = maskFactStringBy(namesSecret, quote + readable + quote)
  // The quotes are gone where the whole text is a credential, or where one runs on past its end.
  if (!judged.startsWith(quote) || !judged.endsWith(quote))
    return REDACTION_MASK
  const shown = judged.slice(1, -1)
  // As the saved text is judged: it can show no more than this one.
  return maskFactStringBy(
    namesSecret,
    write(
      freeQuote === undefined
        ? shown.replaceAll(BACKTICK_STAND_IN, '`')
        : shown,
    ),
  )
}
