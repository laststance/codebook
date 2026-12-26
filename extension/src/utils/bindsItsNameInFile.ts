import {
  lineOfToken,
  tokenBefore,
  type TokenizedSource,
} from './functionBodiesOf'
import { tokenTextOf } from './sourceTokens'

/** Files whose code is a module without an import or export: those of a component, and the endings Node reads as modules. */
const MODULE_PATH = /\.(?:[cm][jt]s|vue|svelte|astro)$/i

/** Whether a file has a scope of its own: the functions of plain scripts share their names with every other script of the page. Called by {@link bindsItsNameInFile}. @example isModule(sourceOf('export {}'), 'src/a.ts') // => true */
function isModule(source: TokenizedSource, path: string): boolean {
  const { text, tokens } = source
  return (
    MODULE_PATH.test(path) ||
    tokens.parents.some(
      (parent, index) =>
        parent === -1 &&
        /^(?:import|export)$/.test(tokenTextOf(text, tokens, index)) &&
        // `import(…)` loads a module from a script, too.
        tokenTextOf(text, tokens, index + 1) !== '(',
    )
  )
}

/** The words that need something behind them, so no statement ends with one. */
const OPERATOR_WORD =
  /^(?:typeof|void|new|delete|await|yield|return|throw|in|of|instanceof|extends|default|else|do|case|as|satisfies)$/

/** Whether a statement begins with a token at the file's own level: the word `export` always does, another one at the file's begin, behind a `;` or a `}`, and on a new line whose one before ends with no operator. Called by {@link bindsItsNameInFile}. @example beginsStatement(sourceOf('const a =\n  function b() {}'), 3) // => false */
function beginsStatement(source: TokenizedSource, index: number): boolean {
  const { text, tokens } = source
  const before = tokenBefore(source, index)
  const word = tokenTextOf(text, tokens, before)
  if (tokenTextOf(text, tokens, index) === 'export' || /^[;}]?$/.test(word))
    return true
  const isOperator =
    tokens.kinds[before] === 'sign' ||
    tokens.kinds[before] === 'comma' ||
    /^[^\w\s$()[\]]$/.test(word) ||
    OPERATOR_WORD.test(word)
  return !isOperator && lineOfToken(source, before) < lineOfToken(source, index)
}

/** Whether nothing but a function is given to a constant (`= (row) => {`, `= async row => {`): `= old ?? …` or a second constant can hold what another file gives. Called by {@link bindsItsNameInFile}. @example isGivenFunction(sourceOf('const a = isOld ? b : (row) => {}'), 1) // => false */
function isGivenFunction(source: TokenizedSource, name: number): boolean {
  const { text, tokens } = source
  const wordAt = (index: number): string => tokenTextOf(text, tokens, index)
  if (wordAt(name + 1) !== '=') return false
  const parameters = wordAt(name + 2) === 'async' ? name + 3 : name + 2
  const behind = Math.max(parameters, tokens.pairs[parameters] ?? -1) + 1
  return (
    wordAt(behind) === '=>' ||
    (wordAt(parameters) === '(' && wordAt(behind) === ':')
  )
}

/**
 * Whether a function of JavaScript or TypeScript gives its name to the whole file it stands in, so a call by that name in the file means this function and none of another file.
 *
 * Why: `const local = function finish() { … }` knows `finish` only inside itself, so `finish()` elsewhere in that file can still be the function a tour left.
 * Called by the reader of a source's flow ({@link sourceFlowOf}) for each function that carries the name of a call.
 *
 * @param source - The source with its tokens.
 * @param name - The token that names the function.
 * @param path - The source's path.
 * @returns `true` for a function declaration and a constant that is given a function, outside every bracket of a module; `false` where that is not certain.
 * @example bindsItsNameInFile(sourceOf('export function finish() {}'), 2, 'src/a.ts') // => true
 */
export function bindsItsNameInFile(
  source: TokenizedSource,
  name: number,
  path: string,
): boolean {
  const { text, tokens } = source
  const wordAt = (index: number): string => tokenTextOf(text, tokens, index)
  if (tokens.parents[name] !== -1 || !isModule(source, path)) return false
  let first = tokenBefore(source, name)
  // A generator: `function* rows() { … }`.
  if (wordAt(first) === '*') first = tokenBefore(source, first)
  if (wordAt(first) === 'const') return isGivenFunction(source, name)
  if (wordAt(first) !== 'function') return false
  while (/^(?:async|default|export)$/.test(wordAt(tokenBefore(source, first))))
    first = tokenBefore(source, first)
  return beginsStatement(source, first)
}
