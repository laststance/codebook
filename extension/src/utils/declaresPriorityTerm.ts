import {
  DECLARATION_MODIFIERS,
  RUST_DECLARATION_PREFIX,
  isCallbackLine,
  methodHeadPattern,
} from './declarationHead'
import { escapeRegExp } from './escapeRegExp'
import { routeTermLeafName } from './routeIdentifierMember'

/**
 * Tells whether a source line declares a name: a JS/TS `function`, `function*`, `class`, `const`, `let` or `var` declaration, a JS/TS method head, or a Rust `fn`, `struct`, `enum`, `trait`, `type`, `mod`, `const`, `static` or `macro_rules!` declaration.
 * @param line - One source line.
 * @param name - The declared name to look for, compared without regard to case.
 * @returns `true` for `export default async function pasteItem() {`, `pub(crate) async fn matches_range(` and `  pasteItem(source) {`; `false` for calls, callbacks and lines that only reference the name.
 * @example
 * declaresName('async function pasteItem() {', 'pasteItem') // => true
 * declaresName('pub fn matches_range(spec: &str) -> bool {', 'matches_range') // => true
 * declaresName('  await pasteItem()', 'pasteItem') // => false
 */
function declaresName(line: string, name: string): boolean {
  // Only an identifier can be a declared name; an empty part (`a.`) or a path never is.
  if (!/^[\w$]+$/.test(name)) return false
  // Most lines do not hold the name; building the patterns below for each of them took most of a question's time on a long script.
  if (!line.toLowerCase().includes(name.toLowerCase())) return false
  const text = line.trim()
  const escaped = escapeRegExp(name)
  const keywordDeclaration = new RegExp(
    `^${DECLARATION_MODIFIERS}(?:function\\s*\\*?\\s*|class\\s+|(?:const|let|var)\\s+)${escaped}(?![\\w$])`,
    'i',
  )
  if (keywordDeclaration.test(text)) return true
  const rustDeclaration = new RegExp(
    `^${RUST_DECLARATION_PREFIX}(?:(?:fn|struct|enum|trait|type|mod|const)\\s+|static\\s+(?:mut\\s+)?|macro_rules!\\s+)(?:r#)?${escaped}(?![\\w$])`,
    'i',
  )
  if (rustDeclaration.test(text)) return true
  // A method opens its body on its own line; a callback after the name (`=>`, or a `function` expression as in `pasteItem(function () {`) makes the line a call.
  return methodHeadPattern(escaped, 'i').test(text) && !isCallbackLine(text)
}

/**
 * Tells whether a source line declares one of the identifiers a route reply named, so a Wiki question's excerpt can rank that declaration above every line that only mentions them.
 * Why: Cycle 0123 (F3, Issue #316) — the declaration of `pasteItem` ranked below call sites of other route identifiers, so single lines of those filled the excerpt before the function's head.
 * Called by {@link selectWikiSourceLines} to score each line of a long file, by its anchor pass to find the anchors that declare a route identifier, and by {@link answerDeepWikiQuestionWithPrompt} to see which identifiers of the question a named source declares.
 * @param line - One source line.
 * @param priorityTerms - The identifiers the route reply named, lowercased; a dotted or Rust `::`-qualified identifier is matched by its last part.
 * @returns `true` when the line declares the name of any identifier.
 * @example
 * declaresPriorityTerm('export async function pasteItem() {', ['clipboard', 'pasteitem']) // => true
 * declaresPriorityTerm('pub fn matches_range() {', ['semver_range::matches_range']) // => true
 * declaresPriorityTerm('await pasteItem()', ['pasteitem']) // => false
 */
export function declaresPriorityTerm(
  line: string,
  priorityTerms: readonly string[],
): boolean {
  return priorityTerms.some((term) =>
    declaresName(line, routeTermLeafName(term)),
  )
}
