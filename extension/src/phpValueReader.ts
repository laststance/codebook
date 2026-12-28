import {
  BASH_NOT_LISTED_NAME,
  PEST_METHOD_PREFIX,
  PHP_KEPT_BEHIND_GET,
  PHP_READ_MAX_BYTES,
  PHP_READ_MAX_VALUES,
} from './constants'
import type {
  PhpEvaluator,
  PhpInspection,
  PhpRunningTest,
  PhpScope,
  PhpStopReader,
  ShownPhpVariable,
} from './phpDebugTypes'
import { phpInspectionPathSchema } from './phpInspectionPathSchema'
import type {
  PhpNamingTexts,
  PhpPathStep,
  PhpReadAnswer,
  PhpReadRequest,
  PhpUntold,
  PhpValue,
} from './phpReaderSchemas'
import type { PhpRunMask } from './phpTestRuntimeTypes'
import { askPhpReader, PhpReaderFailure } from './utils/askPhpReader'
import { decodePhpBytes } from './utils/decodePhpBytes'
import { isSecretPhpPath, judgePhpMembers } from './utils/judgePhpMembers'
import { phpMemberLabel } from './utils/phpMemberLabel'
import { phpPathSteps, phpPathTexts } from './utils/phpPathSteps'
import { placesInPhpTrace } from './utils/placesInPhpTrace'
import { maskedPhpValue, shownPhpValue } from './utils/shownPhpValue'
import { onOneLine, writtenPhpName } from './utils/writtenPhpText'

type ValueAnswer = Extract<PhpReadAnswer, { kind: 'value' }>

/** What the row says that stands for the rest when an answer reached its bound of values or bytes. */
const ANSWER_CUT = `Codebook reads at most ${PHP_READ_MAX_VALUES.toLocaleString('en-US')} values and ${PHP_READ_MAX_BYTES / 1_048_576} MB at a time. Open one value to see more of it.`
const NOT_SET: PhpInspection = { missing: 'was not set at this stop' }
/** What stands in place of the members of an object that are not told. */
const WHY_UNTOLD: Readonly<Record<PhpUntold, string>> = {
  'program-code':
    'A look into this object would run code of the program: its class has a __clone or __destruct method.',
  untold: 'PHP does not tell what this object holds.',
}
/** Why a declared path ends at a step, where the value before it says so itself. */
const WHY_MISSING: Readonly<
  Record<
    Exclude<NonNullable<ValueAnswer['missing']>, 'no-such-member' | 'not-set'>,
    string
  >
> = {
  'answered-by-code':
    'the object has no such property, and its class answers for one by code of the program (__get), which Codebook does not run',
  'lazy-object':
    'the step before it is a lazy object that the program has not initialized',
  'program-code':
    'a look into the step before it would run code of the program',
  untold: 'PHP does not tell what the step before it holds',
}
/** Why a property without a value of its own cannot be given. */
const WHY_COMPUTED: Partial<Record<PhpValue['kind'], string>> = {
  'property-hook':
    'a property hook computes it, and Codebook runs no code of the program',
  computed: 'PHP itself computes it when a program reads it',
}

/** Why a declared path gives no value although something may stand there. */
const couldNotRead = (why: string): PhpInspection => ({
  missing: `could not be read: ${why}`,
})

/** The texts of a function's own `$name` and `$key`, which say what its `$value` is. Called by {@link PhpValueReader} for a list of variables. */
function namingAmong(
  variables: ReadonlyArray<{ name: { name: string }; value: PhpValue }>,
): PhpNamingTexts {
  const names = variables.flatMap(({ name, value }) => {
    const plainName = decodePhpBytes(name.name)
    const isNaming = plainName === 'name' || plainName === 'key'
    return isNaming && value.kind === 'string' ? (value.bytes ?? []) : []
  })
  return { names }
}

/**
 * Reads the values of one pause of a PHP and gives each the text Codebook shows for it.
 *
 * Why it exists: the editor's Variables view, the facts the chat reads and the replay have to say the same about one value, nothing of the program may run because somebody looks, and a secret has to stay hidden on every way that leads to it: in a list, on its second page and as a declared path.
 * Created for every pause by the run's debugger (`PhpDebugTarget.createReader`). Every value is asked for when it is wanted; a reader of an earlier pause rejects, because its evaluator does.
 *
 * @example
 * const reader = new PhpValueReader(evaluator, { mask })
 * await reader.at("$data['title']") // => { variable: { name: "$data['title']", value: "'tea'", type: 'string' } }
 */
export class PhpValueReader implements PhpStopReader {
  /** The question asked last. */
  private last: Promise<unknown> = Promise.resolve()
  /** The texts of the paused function's own `$name` and `$key`, asked for once. */
  private localNaming: Promise<PhpNamingTexts> | undefined
  /** Where each frame stands in PHP's own list of the calls, asked for with the first calling frame somebody opens. */
  private places: Promise<Array<number | undefined>> | undefined

  /** @param options - The run's mask, and the name of the chosen test as a running one tells it. */
  constructor(
    private readonly evaluator: PhpEvaluator,
    private readonly options: { mask: PhpRunMask; chosenTest?: string },
  ) {}

  /** Asks one question when the one before it is answered. The editor opens several values at once, and Xdebug closes a connection on which more than 64 KB wait. */
  private ask<Kind extends PhpReadRequest['kind']>(
    request: Extract<PhpReadRequest, { kind: Kind }>,
  ): Promise<Extract<PhpReadAnswer, { kind: Kind }>> {
    const answer = this.last.then(() =>
      askPhpReader<Kind>(this.evaluator, request),
    )
    this.last = answer.catch(() => undefined)
    return answer
  }

  async runningTest(): Promise<PhpRunningTest | undefined> {
    const { test } = await this.ask({ kind: 'test' })
    if (!test) return undefined
    const { className, methodName, dataSet } = test
    const testClass = decodePhpBytes(className)
    const testName = decodePhpBytes(methodName)
    // Pest 1 writes the row of a dataset behind the name of its test. The chosen name alone tells where it begins, because a title can hold such words too.
    const { chosenTest } = this.options
    const beforeRow = `${chosenTest} with `
    if (chosenTest !== undefined && testName.startsWith(beforeRow))
      return {
        testClass,
        testName: chosenTest,
        dataSet: this.shownName(testName.slice(beforeRow.length)),
      }
    return {
      testClass,
      testName,
      ...(dataSet === undefined
        ? {}
        : { dataSet: this.dataSetName(dataSet, testName) }),
    }
  }

  /** What Laravel's session holds, so its token is hidden in `$csrf = csrf_token()` too. A look that fails leaves them unknown, as every other look at this pause would fail. */
  async keptSecrets(): Promise<string[]> {
    try {
      const { texts } = await this.ask({ kind: 'kept-secrets' })
      return texts.map(decodePhpBytes)
    } catch (error) {
      if (error instanceof PhpReaderFailure) return []
      throw error
    }
  }

  /** The name of a data set as a sentence can hold it: a project can name one after a secret. */
  private shownName(dataSet: string): string {
    return onOneLine(this.options.mask.hide(dataSet))
  }

  /** A data set as PHPUnit names it, or Pest, whose names bring the quotes they need. */
  private dataSetName(dataSet: string | number, testName: string): string {
    if (typeof dataSet === 'number') return `#${dataSet}`
    const name = this.shownName(decodePhpBytes(dataSet))
    return testName.startsWith(PEST_METHOD_PREFIX) ? name : `"${name}"`
  }

  scopes(level: number): Promise<PhpScope[]> {
    return Promise.resolve([
      {
        name: level === 0 ? 'Locals' : 'Arguments',
        read: async () => this.variables(await this.placeOf(level)),
      },
    ])
  }

  /**
   * Finds a frame of the editor among PHP's own calls.
   * @throws {@link PhpReaderFailure} for one that cannot be told apart: the arguments of another function would be shown as its own.
   */
  private async placeOf(level: number): Promise<number> {
    if (level === 0) return 0
    this.places ??= this.readPlaces()
    const places = await this.places.catch((error: unknown) => {
      // The next look asks again.
      this.places = undefined
      throw error
    })
    const place = places[level]
    if (place === undefined)
      throw new PhpReaderFailure(
        'PHP lists the calls above this frame otherwise than Xdebug, because of a generator that yields from another one or a method that __call stands in for, so its arguments cannot be told',
      )
    return place
  }

  private async readPlaces(): Promise<Array<number | undefined>> {
    const { calls, xdebugVersion } = await this.ask({ kind: 'calls' })
    return placesInPhpTrace(
      this.evaluator.stack,
      calls.map(({ where, line }) => ({ where: decodePhpBytes(where), line })),
      xdebugVersion,
    )
  }

  /** @param level - The frame's place among PHP's own calls. */
  private async variables(level: number): Promise<ShownPhpVariable[]> {
    const { variables, isCut } = await this.ask({
      kind: 'variables',
      level,
      depth: 0,
    })
    const members = variables.map(({ name, value }) => ({
      name: { kind: 'key', name } as const,
      value,
    }))
    const secret = judgePhpMembers({ members, naming: namingAmong(members) })
    const shown = members.map(({ name, value }, place) => {
      const plainName = decodePhpBytes(name.name)
      // PHP tells no name for an argument of a closure, so nobody can judge whether it is a secret.
      if (level > 0 && /^\d+$/.test(plainName))
        return maskedPhpValue(`argument ${plainName}`, value, this.options.mask)
      const label = `$${writtenPhpName(this.options.mask.hide(plainName))}`
      return secret.has(place)
        ? maskedPhpValue(label, value, this.options.mask)
        : this.shown(label, value, level, [
            { kind: 'variable', name: name.name },
          ])
    })
    return isCut ? [...shown, this.notListed(ANSWER_CUT)] : shown
  }

  /** Asks for the value a path leads to, without its members. */
  private valueAt(steps: PhpPathStep[]): Promise<ValueAnswer> {
    return this.ask({
      kind: 'value',
      level: 0,
      path: steps,
      depth: 0,
      offset: 0,
    })
  }

  /**
   * Reads one declared path. Nothing of the path is evaluated in the program.
   * @param path - A variable with up to three members.
   * @returns The variable under the declared path, or why it cannot be given.
   * @example await reader.at('$sum') // => { variable: { name: '$sum', value: '480', type: 'int' } }
   */
  async at(path: string): Promise<PhpInspection> {
    const steps = phpPathSteps(path)
    try {
      const answer = await this.valueAt(steps)
      return answer.missing === 'answered-by-code'
        ? await this.answeredByCode(path, answer)
        : await this.inspectionOf(path, steps, answer)
    } catch (error) {
      if (error instanceof PhpReaderFailure) return couldNotRead(error.message)
      throw error
    }
  }

  private async inspectionOf(
    path: string,
    steps: PhpPathStep[],
    answer: ValueAnswer,
  ): Promise<PhpInspection> {
    const { value } = answer
    if (value === undefined) return this.missingAt(steps, answer)
    const whyComputed = WHY_COMPUTED[value.kind]
    if (whyComputed !== undefined) return couldNotRead(whyComputed)
    const naming = [await this.namingOfLocal(steps[0]), ...answer.naming]
    return {
      variable: isSecretPhpPath(steps, naming)
        ? maskedPhpValue(path, value, this.options.mask)
        : this.shown(path, value, 0, steps),
    }
  }

  /** Says that a class answers for a name by code of the program, and names the path that holds the value, if there is one. Called by {@link at}. */
  private async answeredByCode(
    path: string,
    { naming }: ValueAnswer,
  ): Promise<PhpInspection> {
    const instead = await this.readableInstead(path, naming.length)
    const why = WHY_MISSING['answered-by-code']
    return couldNotRead(
      instead === undefined
        ? why
        : `${why}; ${instead} holds what it answers from, so name that path`,
    )
  }

  /**
   * Finds a path that reads what a `__get` would answer from ({@link PHP_KEPT_BEHIND_GET}).
   * @param path - The path as it was declared.
   * @param place - The step whose name the class answers for; the variable is step 0.
   * @returns The whole path, or `undefined` when none of them holds it or a declaration takes no path that long.
   * @example await this.readableInstead('$order->user->exists', 1) // => "$order->relations['user']->exists"
   */
  private async readableInstead(
    path: string,
    place: number,
  ): Promise<string | undefined> {
    const texts = phpPathTexts(path)
    const name = texts[place]!.slice('->'.length)
    for (const kept of PHP_KEPT_BEHIND_GET) {
      const instead = texts.with(place, `${kept.join('')}['${name}']`).join('')
      if (!phpInspectionPathSchema.safeParse(instead).success) continue
      const { value } = await this.valueAt(phpPathSteps(instead))
      if (value !== undefined && WHY_COMPUTED[value.kind] === undefined)
        return instead
    }
    return undefined
  }

  /** Says why a path has no value; the step that failed is the one behind the last container the reader stepped into. */
  private missingAt(
    steps: readonly PhpPathStep[],
    { missing, naming }: ValueAnswer,
  ): PhpInspection {
    if (missing === 'not-set') return NOT_SET
    if (missing !== undefined && missing !== 'no-such-member')
      return couldNotRead(WHY_MISSING[missing])
    const wantsObject = steps[naming.length + 1]?.kind === 'property'
    return couldNotRead(
      `the step before it is no ${wantsObject ? 'object' : 'array'}`,
    )
  }

  /** What stands beside a variable of the paused function: in `setAttribute($key, $value)` the text of `$key` says what `$value` is. Asked for only when the variable is `$value`. */
  private async namingOfLocal(
    step: PhpPathStep | undefined,
  ): Promise<PhpNamingTexts> {
    if (step?.kind !== 'variable' || decodePhpBytes(step.name) !== 'value')
      return {}
    this.localNaming ??= this.readLocalNaming()
    return this.localNaming.catch((error: unknown) => {
      // The next look asks again.
      this.localNaming = undefined
      throw error
    })
  }

  private async readLocalNaming(): Promise<PhpNamingTexts> {
    const variables = []
    for (const path of ['$name', '$key']) {
      const [step] = phpPathSteps(path)
      const { value } = await this.ask({
        kind: 'value',
        level: 0,
        path: [step!],
        depth: 0,
        offset: 0,
      })
      if (step?.kind === 'variable' && value)
        variables.push({ name: step, value })
    }
    return namingAmong(variables)
  }

  private shown(
    name: string,
    value: PhpValue,
    level: number,
    path: PhpPathStep[],
  ): ShownPhpVariable {
    return shownPhpValue(name, value, {
      mask: this.options.mask,
      open: (offset) => this.open(level, path, offset),
    })
  }

  /** Lists the members of a value from one on, and behind them a row for the rest. */
  private async open(
    level: number,
    path: PhpPathStep[],
    offset: number,
  ): Promise<ShownPhpVariable[]> {
    const { value, isCut } = await this.containerAt(level, path, offset)
    const { members = [], count = 0 } = value
    if (value.kind === 'object' && value.untold)
      return [this.notListed(WHY_UNTOLD[value.untold])]
    const shown = this.shownMembers(value, level, path)
    const next = offset + members.length
    if (next >= count) return shown
    const rest = this.notListed(
      isCut
        ? ANSWER_CUT
        : `${(count - next).toLocaleString('en-US')} more. Open this row to list them.`,
    )
    // An answer without a member would only ask the same again.
    const isOver = members.length === 0
    return [
      ...shown,
      isOver ? rest : { ...rest, open: () => this.open(level, path, next) },
    ]
  }

  /** Asks for a page of the members of a value that was shown before. */
  private async containerAt(
    level: number,
    path: PhpPathStep[],
    offset: number,
  ): Promise<{
    value: Extract<PhpValue, { kind: 'array' | 'object' }>
    isCut: boolean
  }> {
    const { value, isCut } = await this.ask({
      kind: 'value',
      level,
      path,
      depth: 1,
      offset,
    })
    if (value?.kind === 'array' || value?.kind === 'object')
      return { value, isCut }
    throw new PhpReaderFailure('PHP did not find the value again')
  }

  /** Names and judges the listed members of one array or object. */
  private shownMembers(
    container: Extract<PhpValue, { kind: 'array' | 'object' }>,
    level: number,
    path: PhpPathStep[],
  ): ShownPhpVariable[] {
    const { members = [], naming = {} } = container
    const className =
      container.kind === 'object' ? decodePhpBytes(container.className) : ''
    const secret = judgePhpMembers({ members, naming })
    return members.map(({ name, value }, place) => {
      const { label } = phpMemberLabel(name, className, (text) =>
        this.options.mask.hide(text),
      )
      // No step leads to a key that is too long; it is among the masked ones.
      return name.kind === 'long-key' || secret.has(place)
        ? maskedPhpValue(label, value, this.options.mask)
        : this.shown(label, value, level, [...path, name])
    })
  }

  private notListed(why: string): ShownPhpVariable {
    return { name: BASH_NOT_LISTED_NAME, value: why, type: 'text' }
  }
}
