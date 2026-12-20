import { homedir } from 'node:os'
import { posix, win32 } from 'node:path'

import { WIKI_PUBLISH_STAGE_INFIX } from '../constants'

/** The file name of the publisher's script, which every update runs to prepare, render and publish. Only a command that runs the bundled script, `<skillDirectory>/publish-wiki.mjs`, as its program or as the script after Node.js, is a step of an update by it ({@link isUpdateCommandLine}); a command that only names the file is none. */
const PUBLISHER_SCRIPT_NAME = 'publish-wiki.mjs'

/** One command of a command line: the words its shell passes on, and the operator that joins it to the command before it (empty for the first). */
type Command = { words: string[]; operator: string }

/** Something the editor reported while an update waited for the chat's first answer: a `file` document that was opened, by its path, or a command that started in a terminal, by its command line. */
type WikiUpdateSignCandidate =
  { kind: 'document'; path: string } | { kind: 'command'; commandLine: string }

/** The places an update's own steps name: the Wiki's output folder, the folder of the bundled Codebook skill, and optional verified managed user-skill `SKILL.md` / `references/deepwiki.md` paths. */
export type WikiUpdatePlaces = {
  outputDirectory: string
  skillDirectory: string
  managedSkillDocumentPaths?: readonly string[]
}

/** How paths are compared on a platform: the separator between folder names, and the form in which two spellings of one path are equal. */
type PathRules = { separator: string; fold: (path: string) => string }

/**
 * Picks the rules by which two paths are compared; called by {@link isWikiUpdateSign} for {@link isUpdateDocument} and {@link isUpdateCommandLine}.
 *
 * Why: on Windows the editor reports a document's path with a lower-case drive letter (`c:\repo`) while the Wiki's folder is known by the spelling of the file system (`C:\repo`), and the file system does not tell case apart.
 *
 * @param platform - The platform Codebook runs on, as `process.platform` names it.
 * @returns For `win32` the backslash and lower-cased paths; otherwise the slash and paths as they are.
 * @example
 * pathRulesOf('win32').fold('C:\\Repo') // => 'c:\\repo'
 * pathRulesOf('linux').fold('/Repo')     // => '/Repo'
 */
function pathRulesOf(platform: string): PathRules {
  return platform === 'win32'
    ? { separator: '\\', fold: (path) => path.toLowerCase() }
    : { separator: '/', fold: (path) => path }
}

/**
 * Says whether a path lies in a folder or is the folder; called by {@link isUpdateDocument} for the output folder and the skill folder.
 * @param path - An absolute path, folded by the platform's rules.
 * @param folder - An absolute folder path without a trailing separator, folded the same way.
 * @param separator - The platform's separator.
 * @returns `true` for the folder itself and for everything below it; `false` for a sibling whose name only starts the same.
 * @example
 * isInside('/repo/.codebook/wiki/codebook-wiki.json', '/repo/.codebook/wiki', '/') // => true
 * isInside('/repo/.codebook/wiki-notes.md', '/repo/.codebook/wiki', '/')           // => false
 */
function isInside(path: string, folder: string, separator: string): boolean {
  return path === folder || path.startsWith(folder + separator)
}

/** A word of a command line as a POSIX shell splits it, a run of the characters that end a command (`;`, `&`, `|`), or a line break, which ends a command too: a word joins quoted parts (`'…'` literally, `"…"` with its escapes), escaped characters and plain characters until white space or such an operator. */
const POSIX_WORD = /(?:'[^']*'|"(?:\\.|[^"\\])*"|\\.|[^\s'"\\;&|])+|[;&|]+|\n/g
/** The same for the shells of Windows, where a backslash is a character of a path and no escape. */
const WINDOWS_WORD = /(?:'[^']*'|"[^"]*"|[^\s'";&|])+|[;&|]+|\n/g
/** The quoted parts and the escaped characters of one word of a POSIX shell, as {@link unquotedWord} reads them. */
const POSIX_QUOTING = /'([^']*)'|"((?:\\.|[^"\\])*)"|\\(.)/g
/** The quoted parts of one word of the shells of Windows. */
const WINDOWS_QUOTING = /'([^']*)'|"([^"]*)"/g
/** An operator between two commands: a run of `;`, `&` and `|`, or a line break. */
const COMMAND_OPERATOR = /^(?:[;&|]+|\n)$/
/** The home folder at the start of a word as it stands in the command line, as a POSIX shell reads it there: `~` unquoted, alone or before a separator; `$HOME` (not the start of a longer name) or `${HOME}`, unquoted or in double quotes. In single quotes, escaped, or `~` in double quotes, it is text. */
const HOME_AT_WRITTEN_START =
  /^(?:~(?=[\\/]|$)|"?\$(?:HOME(?![A-Za-z0-9_])|\{HOME\}))/
/** The same home folder at the start of the word's text once its quotes are gone, which {@link HOME_AT_WRITTEN_START} found there. */
const HOME_AT_TEXT_START = /^(?:~|\$HOME|\$\{HOME\})/
/** The operators after which the next command runs in the folder a `cd` before them changed to: `&&`, `;` and a line break. After `||`, `|` or `&` it runs in another folder or none. */
const OPERATOR_THAT_KEEPS_THE_FOLDER = /^(?:&&|;|\n)$/
/** The programs that change the folder of the commands after them: `cd`, `pushd`, `popd`, and `chdir` of Windows' cmd. */
const FOLDER_CHANGING_PROGRAMS = new Set(['cd', 'pushd', 'popd', 'chdir'])
/** The options of `cd` and `pushd` that leave their folder argument readable: POSIX's `-P` and `-L`, the `/d` of Windows' cmd, and `--`. */
const CD_OPTIONS = new Set(['-P', '-L', '/d', '/D', '--'])
/** The options of Node.js that take the next word as their value when no `=` joins it: a module to load first (`-r`, `--require`, `--import`, `--loader`, `--experimental-loader`), conditions (`-C`, `--conditions`), an environment file (`--env-file`, `--env-file-if-exists`), the input type (`--input-type`), and code (`-e`, `--eval`, `-p`, `--print`). */
const NODE_OPTIONS_WITH_A_VALUE = new Set([
  '-r',
  '--require',
  '--import',
  '--loader',
  '--experimental-loader',
  '-C',
  '--conditions',
  '--env-file',
  '--env-file-if-exists',
  '--input-type',
  '-e',
  '--eval',
  '-p',
  '--print',
])
/** A program that is Node.js, however it is named: `node`, `node.exe`, or either with its folder. */
const NODE_PROGRAM = /(?:^|[\\/])node(?:\.exe)?$/i
/** An option of Node.js that runs no script: it checks the script's syntax, evaluates or prints code of its own, or shows the help or the version (`-c`, `--check`, `-e`, `--eval`, `-p`, `--print`, `-h`, `--help`, `-v`, `--version`), also with its value after `=` or in a cluster of short options (`-pe`). */
const NODE_OPTION_THAT_RUNS_NO_SCRIPT =
  /^(?:-[A-Za-z]*[cehpv][A-Za-z]*|--(?:check|eval|print|help|version)(?:=.*)?)$/

/**
 * Reads one word of a command line as its shell passes it on: without its quotes, and on POSIX with an escaped character as that character; called by {@link commandsOf}.
 * @param word - The word as the command line writes it.
 * @param platform - The platform whose shells the command line is read for.
 * @returns The word's text.
 * @example
 * unquotedWord('"/ext/skills/codebook/publish-wiki.mjs"', 'linux') // => '/ext/skills/codebook/publish-wiki.mjs'
 * unquotedWord('a\\ b', 'linux')                                   // => 'a b'
 */
function unquotedWord(word: string, platform: string): string {
  if (platform === 'win32')
    return word.replace(
      WINDOWS_QUOTING,
      (_part, single?: string, double?: string) => single ?? double ?? '',
    )
  return word.replace(
    POSIX_QUOTING,
    (_part, single?: string, double?: string, escaped?: string) =>
      single ?? double?.replace(/\\(["\\$`])/g, '$1') ?? escaped ?? '',
  )
}

/**
 * Reads the home folder at the start of a word as its shell does ({@link HOME_AT_WRITTEN_START}); called by {@link commandsOf} for each word.
 * @param written - The word as the command line writes it.
 * @param text - The word's text, without its quotes ({@link unquotedWord}).
 * @param homeDirectory - The learner's home folder.
 * @returns The text with the home folder in place of `~`, `$HOME` or `${HOME}` at its start; the text as it is otherwise.
 * @example
 * withHomeFolder('"$HOME/x.mjs"', '$HOME/x.mjs', '/home/learner') // => '/home/learner/x.mjs'
 * withHomeFolder("'$HOME/x.mjs'", '$HOME/x.mjs', '/home/learner') // => '$HOME/x.mjs'
 */
function withHomeFolder(
  written: string,
  text: string,
  homeDirectory: string,
): string {
  return HOME_AT_WRITTEN_START.test(written)
    ? text.replace(HOME_AT_TEXT_START, () => homeDirectory)
    : text
}

/**
 * Starts the next command at an operator; called by {@link readWord}. Operators in a row (`&&` before a line break) end one command, and the first of them joins the next.
 * @param commands - The commands so far.
 * @param operator - The operator.
 * @returns Nothing; `commands` holds the new command.
 * @example
 * startCommand([{ words: ['cd', '/repo'], operator: '' }], '&&')
 */
function startCommand(commands: Command[], operator: string): void {
  if (commands.at(-1)?.words.length === 0) return
  commands.push({ words: [], operator })
}

/**
 * Reads one word or operator of a command line into the commands, as its shell does; called by {@link commandsOf} for each word outside a comment.
 * @param commands - The commands so far.
 * @param word - The word or operator as the command line writes it.
 * @param text - The word's text as the shell passes it on ({@link unquotedWord}, {@link withHomeFolder}).
 * @returns Nothing; `commands` holds the word, or the next command an operator starts.
 * @example
 * readWord(commands, '&&', '&&') // the next word belongs to a new command
 */
function readWord(commands: Command[], word: string, text: string): void {
  if (COMMAND_OPERATOR.test(word)) startCommand(commands, word)
  else commands.at(-1)?.words.push(text)
}

/**
 * Says where the reading of a command line goes on after a word: on POSIX, an unquoted word that starts with `#` begins a comment, which the shell passes over up to the end of its line, so the reading goes on at that line break; called by {@link commandsOf} for each word.
 * Why: the words are matched from the whole line, so a quote inside a comment (the apostrophe of `don't`) would otherwise quote up to the next quote of a later line, and the commands of that line would be read as part of the comment.
 * @param commandLine - The whole command line.
 * @param word - The word as the command line writes it.
 * @param wordIndex - Where the word starts in the command line.
 * @param platform - The platform whose shells the command line is read for; Windows shells know no `#` comment.
 * @returns The index of the line break that ends the comment, the length of the command line for a comment on its last line, and `undefined` for a word that begins no comment.
 * @example
 * endOfComment("# don't\nls", '#', 0, 'linux') // => 7
 * endOfComment('ls /repo', 'ls', 0, 'linux')     // => undefined
 */
function endOfComment(
  commandLine: string,
  word: string,
  wordIndex: number,
  platform: string,
): number | undefined {
  if (platform === 'win32' || !word.startsWith('#')) return undefined
  const lineBreakAt = commandLine.indexOf('\n', wordIndex)
  return lineBreakAt === -1 ? commandLine.length : lineBreakAt
}

/**
 * Splits a command line into its commands and each command into the words its shell passes on, by the boundaries of its arguments; called by {@link isUpdateCommandLine}.
 * Why: a path that merely stands inside another argument, in quoted text, in a comment or at the start of a longer path (`/repo/.codebook/wiki-backup`) is no argument of its own.
 * @param commandLine - The command line as the terminal's shell integration reports it.
 * @param platform - The platform whose shells the command line is read for.
 * @param homeDirectory - The learner's home folder, which `~`, `$HOME` and `${HOME}` at the start of a word name ({@link withHomeFolder}).
 * @returns The commands between the operators `;`, `&` and `|` (and `&&`, `||`) and line breaks, each as its words and the operator before it.
 * @example
 * commandsOf('cd ~/ext && node "publish-wiki.mjs" --output .codebook/wiki', 'linux', '/home/learner')
 * // => [{ words: ['cd', '/home/learner/ext'], operator: '' }, { words: ['node', 'publish-wiki.mjs', '--output', '.codebook/wiki'], operator: '&&' }]
 */
function commandsOf(
  commandLine: string,
  platform: string,
  homeDirectory: string,
): Command[] {
  const commands: Command[] = [{ words: [], operator: '' }]
  // A copy of the pattern of words, whose position the reading moves past a comment.
  const wordPattern = new RegExp(
    platform === 'win32' ? WINDOWS_WORD : POSIX_WORD,
  )
  for (
    let match = wordPattern.exec(commandLine);
    match !== null;
    match = wordPattern.exec(commandLine)
  ) {
    const [word] = match
    const commentEnd = endOfComment(commandLine, word, match.index, platform)
    // A comment's text is no word: the reading goes on at the line break after it, where the next command starts.
    if (commentEnd !== undefined) wordPattern.lastIndex = commentEnd
    else
      readWord(
        commands,
        word,
        withHomeFolder(word, unquotedWord(word, platform), homeDirectory),
      )
  }
  return commands.filter(({ words }) => words.length > 0)
}

/**
 * Reads the folder a command changes to: `cd`, `pushd` or `chdir` with one folder, after the options that keep it readable ({@link CD_OPTIONS}); called by {@link foldersOf}.
 * @param words - The command's words.
 * @returns
 * - The folder as the command writes it
 * - `unknown` for a change of folder the command line does not tell: `cd` alone, `cd -`, `popd`, another option, or more than one folder
 * - `undefined` for a command that changes no folder
 * @example
 * folderChangeOf(['cd', '-P', '/repo']) // => '/repo'
 * folderChangeOf(['cd'])                // => 'unknown'
 * folderChangeOf(['ls', '/repo'])       // => undefined
 */
function folderChangeOf(words: string[]): string | 'unknown' | undefined {
  const [program = '', ...rest] = words
  if (!FOLDER_CHANGING_PROGRAMS.has(program)) return undefined
  const [target, ...others] = rest.filter((word) => !CD_OPTIONS.has(word))
  const isReadable =
    program !== 'popd' &&
    target !== undefined &&
    target !== '-' &&
    others.length === 0
  return isReadable ? target : 'unknown'
}

/**
 * Resolves the folder of a `cd` from the folder the command ran in; called by {@link foldersOf}.
 * @param target - The folder the `cd` names.
 * @param folder - The folder the `cd` ran in; `undefined` when not known.
 * @param paths - The path rules of the platform.
 * @returns An absolute folder as it is, a relative one in the known folder; `undefined` for a relative one from a folder not known.
 * @example
 * folderOfCd('skills', '/ext', posix)    // => '/ext/skills'
 * folderOfCd('skills', undefined, posix) // => undefined
 */
function folderOfCd(
  target: string,
  folder: string | undefined,
  paths: typeof posix,
): string | undefined {
  if (paths.isAbsolute(target)) return paths.resolve(target)
  return folder === undefined ? undefined : paths.resolve(folder, target)
}

/**
 * Finds the folder each command runs in as far as the command line tells it: a `cd <folder>` or `pushd <folder>` ({@link folderChangeOf}) changes it for the commands after `&&` or `;`, and one it cannot read (`cd` alone, `popd`) leaves it unknown ({@link OPERATOR_THAT_KEEPS_THE_FOLDER}); any other operator, or a relative `cd` from a folder not known ({@link folderOfCd}), leaves it unknown. Called by {@link isUpdateCommandLine}.
 * @param commands - The commands, as {@link commandsOf} split them.
 * @param platform - The platform whose paths the folders are resolved by.
 * @returns For each command, the absolute folder it runs in, or `undefined` when the command line does not tell it.
 * @example
 * foldersOf([{ words: ['cd', '/repo'], operator: '' }, { words: ['ls'], operator: '&&' }], 'linux') // => [undefined, '/repo']
 */
function foldersOf(
  commands: Command[],
  platform: string,
): Array<string | undefined> {
  const paths = platform === 'win32' ? win32 : posix
  let folder: string | undefined
  return commands.map(({ words, operator }) => {
    // The folder a cd changed to holds only after `&&` or `;`.
    if (!OPERATOR_THAT_KEEPS_THE_FOLDER.test(operator)) folder = undefined
    const current = folder
    const change = folderChangeOf(words)
    // A change of folder the command line does not tell leaves the folder unknown; a readable one sets it.
    if (change === 'unknown') folder = undefined
    else if (change !== undefined) folder = folderOfCd(change, current, paths)
    return current
  })
}

/**
 * Reads a word as the path it names in the folder its command runs in; called by {@link isUpdateCommandLine} for the script and for each word compared with the Wiki's folder.
 * @param word - The word.
 * @param folder - The folder the command runs in, from {@link foldersOf}; `undefined` when not known.
 * @param platform - The platform whose paths are resolved.
 * @returns The absolute path a relative word names in a known folder; the word as it is otherwise.
 * @example
 * pathIn('.codebook/wiki', '/repo', 'linux')   // => '/repo/.codebook/wiki'
 * pathIn('.codebook/wiki', undefined, 'linux') // => '.codebook/wiki'
 */
function pathIn(
  word: string,
  folder: string | undefined,
  platform: string,
): string {
  return folder === undefined
    ? word
    : (platform === 'win32' ? win32 : posix).resolve(folder, word)
}

/**
 * Reads the words after Node.js as Node.js reads them: its options, each passing over the next word when it takes it as its value ({@link NODE_OPTIONS_WITH_A_VALUE}), up to the script: the first other word, or the word after `--`; called by {@link scriptOf} and {@link runsNoScript}.
 * @param words - The command's words, Node.js first.
 * @returns The options before the script, and the script; `undefined` for Node.js without one.
 * @example
 * nodeCommandOf(['node', '--require', './hook.js', '/ext/publish-wiki.mjs']) // => { options: ['--require'], script: '/ext/publish-wiki.mjs' }
 */
function nodeCommandOf(words: string[]): {
  options: string[]
  script: string | undefined
} {
  const options: string[] = []
  // Each word after Node.js in turn, up to the script.
  for (let index = 1; index < words.length; index += 1) {
    const word = words[index] ?? ''
    if (word === '--') return { options, script: words[index + 1] }
    if (!word.startsWith('-')) return { options, script: word }
    options.push(word)
    // An option that takes the next word as its value passes over it.
    if (NODE_OPTIONS_WITH_A_VALUE.has(word)) index += 1
  }
  return { options, script: undefined }
}

/**
 * Picks the script a command runs: its program, or the script Node.js runs ({@link nodeCommandOf}); called by {@link isUpdateCommandLine}.
 * @param words - The command's words.
 * @returns The program, or the script when the program is Node.js; `undefined` for Node.js without a script.
 * @example
 * scriptOf(['node', '-r', './hook.js', '/ext/publish-wiki.mjs', '--prepare']) // => '/ext/publish-wiki.mjs'
 * scriptOf(['ls', '/repo'])                                                    // => 'ls'
 */
function scriptOf(words: string[]): string | undefined {
  const [program = ''] = words
  return NODE_PROGRAM.test(program) ? nodeCommandOf(words).script : program
}

/**
 * Says whether a command is Node.js with an option before its script that runs no script ({@link NODE_OPTION_THAT_RUNS_NO_SCRIPT}), the options read as Node.js reads them ({@link nodeCommandOf}); called by {@link isUpdateCommandLine}, for which such a command is no step of an update whatever it names.
 * @param words - The command's words.
 * @returns `true` for `node --check <script>` or `node --require fs --check <script>`; `false` for another program, and for Node.js whose options before the script all run it.
 * @example
 * runsNoScript(['node', '--require', 'fs', '--check', '/ext/publish-wiki.mjs']) // => true
 * runsNoScript(['node', '--no-warnings', '/ext/publish-wiki.mjs'])              // => false
 */
function runsNoScript(words: string[]): boolean {
  const [program = ''] = words
  return (
    NODE_PROGRAM.test(program) &&
    nodeCommandOf(words).options.some((option) =>
      NODE_OPTION_THAT_RUNS_NO_SCRIPT.test(option),
    )
  )
}

/**
 * Says whether a word of a command names a path, compared as the platform compares paths: folded, with the platform's separator and without a trailing separator; called by {@link isUpdateCommandLine}.
 * @param word - The word of the command.
 * @param path - The absolute path it is compared with.
 * @param rules - How paths are compared on this platform.
 * @returns `true` for the same path; `false` for another one, also for a longer path that only starts with it.
 * @example
 * namesPath('/repo/.codebook/wiki/', '/repo/.codebook/wiki', pathRulesOf('linux'))       // => true
 * namesPath('/repo/.codebook/wiki-backup', '/repo/.codebook/wiki', pathRulesOf('linux')) // => false
 */
function namesPath(word: string, path: string, rules: PathRules): boolean {
  const comparable = (written: string): string =>
    rules.fold(written.replace(/[\\/]+$/, '')).replaceAll('/', rules.separator)
  return comparable(word) === comparable(path)
}

/**
 * Says whether a command line is a step of an update, read by the boundaries of its arguments ({@link commandsOf}); called by {@link isWikiUpdateSign} for a command a terminal started.
 * @param commandLine - The command line as the terminal's shell integration reports it.
 * @param places - The Wiki's output folder and the bundled skill's folder.
 * @param rules - How paths are compared on this platform.
 * @param platform - The platform whose shells the command line is read for.
 * @param homeDirectory - The learner's home folder, for `~`, `$HOME` and `${HOME}` at the start of a word.
 * @returns `true` when one of its commands runs the bundled publisher (its path as the program, or as the script Node.js runs; from the home folder or relative to the folder of a `cd` before it, too), or has the Wiki's output folder itself as an argument (the publisher's `--output` value, or a command that lists that folder); `false` when it names either only inside another argument, in quoted text, without its folder or in a longer path, or in a command of Node.js that runs no script ({@link runsNoScript}).
 * @example
 * isUpdateCommandLine('node /ext/skills/codebook/publish-wiki.mjs --prepare --project /repo --output /repo/.codebook/wiki', places, pathRulesOf('linux'), 'linux', '/home/learner') // => true
 * isUpdateCommandLine('ls /repo/.codebook/wiki-backup', places, pathRulesOf('linux'), 'linux', '/home/learner')                                                                    // => false
 */
function isUpdateCommandLine(
  commandLine: string,
  places: WikiUpdatePlaces,
  rules: PathRules,
  platform: string,
  homeDirectory: string,
): boolean {
  const publisher =
    places.skillDirectory + rules.separator + PUBLISHER_SCRIPT_NAME
  const commands = commandsOf(commandLine, platform, homeDirectory)
  const folders = foldersOf(commands, platform)
  return commands.some(({ words }, index) => {
    const named = (word: string): string =>
      pathIn(word, folders[index], platform)
    return (
      !runsNoScript(words) &&
      (namesPath(named(scriptOf(words) ?? ''), publisher, rules) ||
        words.some((word) =>
          namesPath(named(word), places.outputDirectory, rules),
        ))
    )
  })
}

/**
 * Says whether an opened file is one an update's steps name; called by {@link isWikiUpdateSign} for a `file` document.
 * @param path - The document's absolute path.
 * @param places - The Wiki's output folder and the bundled skill's folder.
 * @param rules - How paths are compared on this platform.
 * @returns `true` for a file in the output folder, in a folder the publisher prepared beside it (`<output>.stage-…`) or in the skill's folder.
 * @example
 * isUpdateDocument('/repo/.codebook/wiki.stage-3f6c/codebook-wiki.json', places, pathRulesOf('linux')) // => true
 * isUpdateDocument('/repo/src/a.ts', places, pathRulesOf('linux'))                                    // => false
 */
function isUpdateDocument(
  path: string,
  places: WikiUpdatePlaces,
  rules: PathRules,
): boolean {
  const document = rules.fold(path)
  const output = rules.fold(places.outputDirectory)
  return (
    isInside(document, output, rules.separator) ||
    document.startsWith(output + WIKI_PUBLISH_STAGE_INFIX) ||
    isInside(document, rules.fold(places.skillDirectory), rules.separator) ||
    (places.managedSkillDocumentPaths?.some((managedPath) =>
      namesPath(path, managedPath, rules),
    ) ??
      false)
  )
}

/**
 * Says whether something the editor reported belongs to the Wiki update that waits for the chat's first answer, so that the learner's own work in the window (a file they open, a command they run) is not taken for the chat's.
 *
 * Why: the editor's events are those of the whole window. Only what an update's own steps name counts: the request tells the chat to read the Wiki's manifest and the installed Codebook skill, and the skill has it prepare a folder beside the Wiki (`<output>.stage-…`) and run the publisher's script. A learner does not open a file of the generated Wiki, of a prepared folder or of the extension's skill folder, nor run the publisher, in the half minute after they pressed Update. A terminal that merely opens names nothing and does not count.
 * Trigger: the extension calls it for every opened `file` document and every command a terminal starts while {@link startWikiChatUpdate} waits.
 *
 * @param candidate - What the editor reported.
 * @param places - The Wiki's output folder and the bundled skill's folder, both absolute.
 * @param platform - The platform whose rules compare the paths; the one Codebook runs on when omitted.
 * @param homeDirectory - The learner's home folder, which `~`, `$HOME` and `${HOME}` at the start of a command's word name; the one of this process when omitted.
 * @returns
 * - A document in the output folder, in a prepared folder beside it or in the skill's folder: `true`
 * - A command line that runs the bundled publisher or has the output folder itself as an argument, read by the boundaries of its arguments, with the home folder and the folder of a `cd` before it read as its shell reads them: `true`
 * - Anything else: `false`
 * @example
 * isWikiUpdateSign({ kind: 'document', path: '/repo/.codebook/wiki/codebook-wiki.json' }, places) // => true
 * isWikiUpdateSign({ kind: 'document', path: '/repo/src/a.ts' }, places)                         // => false
 * isWikiUpdateSign({ kind: 'command', commandLine: 'pnpm test' }, places)                        // => false
 */
export function isWikiUpdateSign(
  candidate: WikiUpdateSignCandidate,
  places: WikiUpdatePlaces,
  platform: string = process.platform,
  homeDirectory: string = homedir(),
): boolean {
  const rules = pathRulesOf(platform)
  return candidate.kind === 'command'
    ? isUpdateCommandLine(
        candidate.commandLine,
        places,
        rules,
        platform,
        homeDirectory,
      )
    : isUpdateDocument(candidate.path, places, rules)
}
