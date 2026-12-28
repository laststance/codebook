import {
  BASH_LISTED_VARIABLES_LIMIT,
  BASH_NOT_LISTED_NAME,
  BASH_SHELL_SCOPE_NAME,
  BASH_VALUE_MAX_CHARS,
  BASH_VALUE_NOT_SHOWN_START,
  REDACTION_MASK,
} from './constants'
import type { BashText, PausedBashShell } from './pausedBashShell'
import { isSecretName } from './utils/isSecretName'
import { writtenWithoutCredentials } from './utils/writtenWithoutCredentials'

/** A variable of a paused script as Codebook shows it, in the editor, the chat and the replay alike. */
export type ShownBashVariable = {
  name: string
  /** The value in double quotes with its control characters written out, or what stands for it. */
  value: string
  type: 'text' | 'array' | 'reference' | 'not set'
  /** An array's elements. */
  children: ShownBashVariable[]
}

/** Variables Bash itself keeps: reading some changes them (`RANDOM`), others show the debugger's own state. */
const BASH_OWN_NAME =
  /^(?:BASH.*|COMP_.*|COPROC|DIRSTACK|EPOCH.*|EUID|FUNCNAME|GROUPS|HISTCMD|HOSTNAME|HOSTTYPE|IFS|LINENO|MACHTYPE|OLDPWD|OPTERR|OPTIND|OSTYPE|PATH|PIPESTATUS|PPID|PS4|PWD|RANDOM|SECONDS|SHELL|SHELLOPTS|SHLVL|SRANDOM|TERM|UID|_)$/

/** What a declared path gives: the variable, or why there is none, as the end of a sentence that names the path. */
type BashInspection = { variable: ShownBashVariable } | { missing: string }

/** A part of the Variables view; `isFolded` for one that is read only when the learner opens it. */
type BashScope = {
  name: string
  isFolded: boolean
  read(): ShownBashVariable[] | Promise<ShownBashVariable[]>
}

/** Variables whose value at a pause is the debugger's own, or changes because it is read. A local of the same name is an ordinary one. */
const NOT_THE_SCRIPTS =
  /^(?:BASH_(?:ARGC|ARGV|ARGV0|COMMAND|TRAPSIG)|RANDOM|SRANDOM|SHELLOPTS|_)$/

/** `list[0]`, `map[some key]`, `$0`, `$1`, `$?`, `usage`: a name with an optional index. A key with a control character is no path. */
const VALUE_PATH =
  /^(\$(?:0|[1-9]\d*|[?#])|[A-Za-z_]\w*)(?:\[([^\]\p{Cc}]+)\])?$/u

const NOT_SET: BashInspection = { missing: 'was not set at this stop' }
const NO_PATH: BashInspection = {
  missing:
    'could not be read: Codebook reads a name, an element such as files[0] or count[apples], $0, $1, $# and $?',
}

/** What stands for an array: its size, and how many of its elements are shown when not all are. @example arraySizeOf(300, 256) // => '(300, the first 256 shown)' */
function arraySizeOf(total: number, shown: number): string {
  return shown === total ? `(${total})` : `(${total}, the first ${shown} shown)`
}

/** A name the script unset, or declared without a value. */
function notSet(name: string): ShownBashVariable {
  return { name, value: '[not set]', type: 'not set', children: [] }
}

const MASKED: Omit<ShownBashVariable, 'name'> = {
  value: REDACTION_MASK,
  type: 'text',
  children: [],
}

/** What stands under Locals when they cannot be told from the other variables. */
const LOCALS_NOT_LISTED: ShownBashVariable = {
  name: BASH_NOT_LISTED_NAME,
  value:
    "Bash cannot list them here without a secret's value, or they are too long together. Globals and Callers holds them.",
  type: 'text',
  children: [],
}

/** A variable that was read; one without a value was not set. */
function given(variable: ShownBashVariable): BashInspection {
  return variable.type === 'not set' ? NOT_SET : { variable }
}

/** One of the values the stop's report brought, or an element of it. */
function withKey(
  variable: ShownBashVariable,
  key: string | undefined,
  path: string,
): BashInspection {
  if (key === undefined) return given(variable)
  const element = variable.children.find(({ name }) => name === `[${key}]`)
  return element ? given({ ...element, name: path }) : NOT_SET
}

/**
 * Reads the variables of a paused script and gives each the text Codebook shows for it.
 *
 * Why it exists: the editor's Variables view, the facts the chat reads and the replay have to say the same about one value, and a name that can hold a secret must never be asked for.
 * Created by {@link BashDebugServer} for every pause; the arguments and the shell's state come from the stop's report, everything else is read on demand.
 *
 * @example
 * const values = new BashStopValues(shell, ['PATH', 'HOME'], sanitize)
 * await values.at('usage') // => { variable: { name: 'usage', value: '"usage: deploy target"', type: 'text', children: [] } }
 */
export class BashStopValues {
  private readonly inherited: ReadonlySet<string>

  constructor(
    private readonly shell: PausedBashShell,
    /** The exported names the script began with. */
    inheritedNames: readonly string[],
    private readonly sanitize: (text: string) => string,
  ) {
    this.inherited = new Set(inheritedNames)
  }

  /**
   * The parts of the Variables view of the paused frame, in their order; the first one stands open. The replay records the ones that are not folded.
   * @returns Outside a function the script's own variables come first, in a function its locals and arguments. `Locals` is left out when there are none; when they cannot be told from the others it says so, and all variables stand open.
   * @example (await values.scopes()).map(({ name }) => name) // => ['Script variables', 'Arguments', 'Shell', 'Environment']
   */
  async scopes(): Promise<BashScope[]> {
    const isInFunction = this.isInFunction()
    const known = isInFunction ? await this.shell.locals() : []
    const hasLocals = known === undefined || known.length > 0
    const others = (name: string, isFolded: boolean): BashScope => ({
      name,
      isFolded,
      read: () => this.globals(),
    })
    const locals: BashScope = {
      name: 'Locals',
      isFolded: false,
      read: () => (known ? this.readAll(known) : [LOCALS_NOT_LISTED]),
    }
    return [
      ...(isInFunction ? [] : [others('Script variables', false)]),
      ...(hasLocals ? [locals] : []),
      { name: 'Arguments', isFolded: false, read: () => this.arguments() },
      {
        name: BASH_SHELL_SCOPE_NAME,
        isFolded: false,
        read: () => this.state(),
      },
      ...(isInFunction
        ? [others('Globals and Callers', known !== undefined)]
        : []),
      { name: 'Environment', isFolded: true, read: () => this.environment() },
    ]
  }

  /** `$#` and the arguments of the running function, or of the script outside a function. */
  private arguments(): ShownBashVariable[] {
    const { argCount, args } = this.shell.report
    return [
      this.shownText('$#', String(argCount)),
      ...args.map((argument, index) => this.shown(`$${index + 1}`, argument)),
    ]
  }

  /** What the last command left, and where the script stands. */
  private state(): ShownBashVariable[] {
    const { status, pipeStatus, folder, command, subshell } = this.shell.report
    return [
      this.shownText('$?', status),
      {
        name: 'PIPESTATUS',
        value: `(${pipeStatus.join(' ')})`,
        type: 'array',
        children: pipeStatus.map((code, index) =>
          this.shownText(`[${index}]`, code),
        ),
      },
      folder === undefined ? notSet('PWD') : this.shownText('PWD', folder),
      this.shownText('BASH_COMMAND', command),
      subshell === ''
        ? notSet('BASH_SUBSHELL')
        : this.shownText('BASH_SUBSHELL', subshell),
      ...this.place(),
    ]
  }

  /** Where the script says it stands: its own name and the call stack as Bash gives them to the paused line, index 0 being the paused frame. In the shell these variables hold the debugger's own functions at a pause, so they come from the stop's report. */
  private place(): ShownBashVariable[] {
    const { scriptName, frames, line } = this.shell.report
    const callLines = frames.slice(1).map((frame) => String(frame.line))
    const names = frames.flatMap(({ name }) => name ?? [])
    return [
      this.shownText('$0', scriptName),
      this.shownList(
        'BASH_SOURCE',
        frames.map(({ source }) => source),
      ),
      // Bash sets it only while a function runs, not in the commands of a sourced file.
      this.isInFunction() && names.length > 0
        ? this.shownList('FUNCNAME', names)
        : notSet('FUNCNAME'),
      // Nothing called the script itself.
      this.shownList('BASH_LINENO', [...callLines, '0']),
      this.shownText('LINENO', String(line)),
    ]
  }

  /** Whether a function runs; below the script itself stand only files it reads. */
  private isInFunction(): boolean {
    return this.shell.report.frames
      .slice(0, -1)
      .some(({ name }) => name !== 'source')
  }

  private shownList(name: string, texts: readonly string[]): ShownBashVariable {
    const shown = texts.slice(0, BASH_LISTED_VARIABLES_LIMIT)
    return {
      name,
      value: arraySizeOf(texts.length, shown.length),
      type: 'array',
      children: shown.map((text, index) => this.shownText(`[${index}]`, text)),
    }
  }

  /** The names of the running function's own variables, as far as they are known. */
  private async locals(): Promise<string[]> {
    return (this.isInFunction() && (await this.shell.locals())) || []
  }

  /** Every other variable of the script, up to a bound that it names; a calling function's locals stand among them, because Bash does not keep them apart. */
  private async globals(): Promise<ShownBashVariable[]> {
    const { all } = await this.shell.names()
    const locals = new Set(await this.locals())
    const names = all.filter(
      (name) =>
        !locals.has(name) &&
        !this.inherited.has(name) &&
        !BASH_OWN_NAME.test(name),
    )
    const listed = await this.readAll(
      names.slice(0, BASH_LISTED_VARIABLES_LIMIT),
    )
    const left = names.length - listed.length
    return left > 0
      ? [
          ...listed,
          {
            name: BASH_NOT_LISTED_NAME,
            value: `${left} more variables. The article can ask for one by its name.`,
            type: 'text',
            children: [],
          },
        ]
      : listed
  }

  /** What the script got from its environment. */
  private async environment(): Promise<ShownBashVariable[]> {
    const { all } = await this.shell.names()
    return this.readAll(all.filter((name) => this.inherited.has(name)))
  }

  /**
   * Reads one declared path. Nothing of the path is evaluated in the shell.
   * @param path - A name, `$1`, `$?`, `$#`, or an array with an index or key.
   * @returns The variable under the declared path, or why it cannot be given.
   * @example await values.at('list[0]') // => { variable: { name: 'list[0]', value: '"a b"', type: 'text', children: [] } }
   */
  async at(path: string): Promise<BashInspection> {
    const match = VALUE_PATH.exec(path)
    if (!match) return NO_PATH
    const [, name = '', key] = match
    return name.startsWith('$')
      ? this.parameter(name, key, path)
      : this.named(name, key, path)
  }

  /** `$0`, `$1`, `$#` or `$?`, which the stop's report brought. */
  private parameter(
    name: string,
    key: string | undefined,
    path: string,
  ): BashInspection {
    const reported = this.reported(name)
    return reported ? withKey(reported, key, path) : this.missingArgument(name)
  }

  private async named(
    name: string,
    key: string | undefined,
    path: string,
  ): Promise<BashInspection> {
    const isLocal = (await this.locals()).includes(name)
    // A local hides Bash's own variable of its name.
    const reported = isLocal ? undefined : this.reported(name)
    if (reported) return withKey(reported, key, path)
    if (!isLocal && NOT_THE_SCRIPTS.test(name))
      return {
        missing: `could not be read: Bash keeps ${name} itself, and at a pause it holds the debugger's value or changes when it is read`,
      }
    const { all } = await this.shell.names()
    if (!all.includes(name)) return NOT_SET
    return key === undefined
      ? given(await this.readOne(name))
      : this.element(name, key, path)
  }

  private reported(name: string): ShownBashVariable | undefined {
    return [...this.arguments(), ...this.state()].find(
      (variable) => variable.name === name,
    )
  }

  /** An argument behind the first ones the shell sent, or one the function was not given. */
  private missingArgument(name: string): BashInspection {
    const { argCount, args } = this.shell.report
    return Number(name.slice(1)) > argCount
      ? NOT_SET
      : {
          missing: `could not be read: Codebook reads the first ${args.length} of the ${argCount} arguments`,
        }
  }

  private async element(
    name: string,
    key: string,
    path: string,
  ): Promise<BashInspection> {
    if (isSecretName(name) || isSecretName(key))
      return given({ ...MASKED, name: path })
    const value = await this.shell.element(name, key)
    if (value.kind === 'reference')
      return {
        missing: `could not be read: ${name} is a name reference, whose elements Codebook does not follow. Ask for the name it refers to`,
      }
    if (value.kind === 'text') return given(this.shown(path, value))
    return /^(?:0|[1-9]\d*)$/.test(key)
      ? NOT_SET
      : {
          missing: `could not be read: ${name} has no key ${key}, and Codebook works out no index such as i + 1 or -1`,
        }
  }

  private async readAll(
    names: readonly string[],
  ): Promise<ShownBashVariable[]> {
    const variables: ShownBashVariable[] = []
    for (const name of names) variables.push(await this.readOne(name))
    return variables
  }

  private async readOne(name: string): Promise<ShownBashVariable> {
    // Never asked for: the value does not leave the shell.
    if (isSecretName(name)) return { ...MASKED, name }
    const value = await this.shell.read(name)
    if (value.kind === 'text') return this.shown(name, value)
    if (value.kind === 'reference')
      return {
        name,
        value: this.referenceOf(value),
        type: 'reference',
        children: [],
      }
    if (value.kind !== 'array') return notSet(name)
    const { total, elements } = value
    return {
      name,
      value: arraySizeOf(total, elements.length),
      type: 'array',
      children: elements.map(({ index, ...text }) => ({
        // A script can keep a secret as a key.
        name: `[${this.sanitize(index)}]`,
        value: isSecretName(index) ? REDACTION_MASK : this.textOf(text),
        type: 'text',
        children: [],
      })),
    }
  }

  private shownText(name: string, text: string): ShownBashVariable {
    return this.shown(name, { text, length: text.length })
  }

  private shown(name: string, text: BashText): ShownBashVariable {
    return { name, value: this.textOf(text), type: 'text', children: [] }
  }

  private referenceOf(target: BashText): string {
    const shown = `refers to ${this.sanitize(target.text)}`
    return target.length + shown.length - target.text.length >
      BASH_VALUE_MAX_CHARS
      ? `refers to a name of ${target.length.toLocaleString('en-US')} characters`
      : shown
  }

  private textOf({ text, length }: BashText): string {
    const isWhole = length <= BASH_VALUE_MAX_CHARS
    const shown = isWhole
      ? writtenWithoutCredentials(this.sanitize(text), JSON.stringify)
      : ''
    return isWhole && shown.length <= BASH_VALUE_MAX_CHARS
      ? shown
      : `${BASH_VALUE_NOT_SHOWN_START}${length.toLocaleString('en-US')} characters]`
  }
}
