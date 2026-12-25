// Used by the Bun test bootstrap (`../bunTestBootstrap.ts`), which Bun loads into the learner's test process before the test file: it imports nothing.

type AnyFunction = (...callArguments: unknown[]) => unknown

/** A title as the file gives it; one of a table (`test.each`, `describe.each`) can hold places that Bun fills in from the row. */
type Title = { text: string; isTemplate: boolean }

/** One registration of a test: its describes' titles and its own, the timeout it asks for, and whether Bun got the run's limit instead. */
type TestRegistration = {
  path: Title[]
  ownMs: number | undefined
  /** Whether it is a plain `test(name, callback)` call whose callback takes no `done`. */
  isPlain: boolean
}

/** The places Bun fills in from a table's row: `%s` and the like, `$name` and `$row.name`. */
const TITLE_PLACES = /%[a-z#%]|\$[\w#][\w.]*/i

/** Tells whether a value is a function, so its callers need no cast. */
function isFunction(value: unknown): value is AnyFunction {
  return typeof value === 'function'
}

/**
 * Finds the options of a registration: the number or the object after the name. Bun reads three arguments and no more.
 * Called for each registration.
 *
 * @param registration - `(name, callback, 300)`, `(name, { timeout: 300 }, callback)` or a form without options.
 * @returns Their index, `-1` without options, and the timeout they name.
 * @example optionsOf(['adds', body, 300]) // => { index: 2, timeoutMs: 300 }
 */
function optionsOf(registration: readonly unknown[]): {
  index: number
  timeoutMs: number | undefined
} {
  const index = registration
    .slice(0, 3)
    .findIndex(
      (argument, position) =>
        position > 0 &&
        argument !== null &&
        (typeof argument === 'number' || typeof argument === 'object'),
    )
  const options = registration[index]
  const timeoutMs: unknown =
    typeof options === 'object' && options !== null
      ? Reflect.get(options, 'timeout')
      : options
  return {
    index,
    timeoutMs: typeof timeoutMs === 'number' ? timeoutMs : undefined,
  }
}

/**
 * Tells whether a title of the file can be the one Bun reports.
 * Called by the reader of {@link switchOffOwnTimeouts} for each title of a registration's path.
 *
 * @param title - The title as the file gives it.
 * @param reported - The title Bun reports.
 * @returns `true` for the same text, and for a table's title whose text around its places fits.
 * @example canRead({ text: 'adds %d', isTemplate: true }, 'adds 1') // => true
 */
function canRead({ text, isTemplate }: Title, reported: string): boolean {
  if (text === reported || !isTemplate) return text === reported
  const parts = text
    .split(TITLE_PLACES)
    .map((part) => part.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&'))
  return new RegExp(`^${parts.join('[^]*')}$`).test(reported)
}

/**
 * Gives a registration the run's limit as its timeout.
 * Called by {@link switchOffOwnTimeouts} for a plain test with a timeout of its own.
 *
 * @param registration - The call's arguments.
 * @param index - Where its options stand, `-1` without options ({@link optionsOf}).
 * @param limitMs - The run's own limit.
 * @returns The arguments for Bun.
 * @example withLimit(['adds', { timeout: 300, retry: 1 }, body], 1, 600_000) // => ['adds', an object with the timeout 600_000 that inherits the rest, body]
 */
function withLimit(
  registration: readonly unknown[],
  index: number,
  limitMs: number,
): unknown[] {
  if (index < 0) {
    const callbackIndex = registration.findLastIndex(isFunction)
    // An `undefined` before or behind the callback would leave the limit in a fourth place, which Bun does not read.
    return [
      ...registration.slice(0, Math.min(callbackIndex, 1)),
      registration[callbackIndex],
      limitMs,
    ]
  }
  const options = registration[index]
  // Bun also reads what the file's object inherits or hides, so that object stays behind the one changed value.
  return registration.with(
    index,
    typeof options === 'number'
      ? limitMs
      : Object.create(Object(options), {
          timeout: { value: limitMs, enumerable: true },
        }),
  )
}

/**
 * Switches the timeout off that a plain `test(name, callback)` gives itself, by its options or by the file's `setDefaultTimeout`: Bun gets the run's limit instead.
 *
 * Why it exists: Bun checks a test's own timeout in native code against a deadline set when the test begins, so a test that stands paused longer fails, although it passes without the debugger.
 * What stays as it is: a test that waits for `done`, every other form (`test.each`, `test.failing`, …) and every hook. Their outcome depends on Bun's own timeout, so the run says that pauses count.
 * Called once by the test bootstrap, before the test file loads, unless a module that ran before could hold Bun's own functions.
 *
 * @param bunTest - The `bun:test` module.
 * @param limitMs - The run's own limit.
 * @returns The replacement of `test` (and `it`, the same function), and the reader of what became of a test's timeout; `undefined` when the module kept its own function.
 * @example switchOffOwnTimeouts(bunTest, 600_000)?.ownTimeoutOf(['cart', 'adds']) // => { offMs: 300 } after describe('cart', () => { test('adds', body, 300) })
 */
export function switchOffOwnTimeouts(
  bunTest: object,
  limitMs: number,
):
  | {
      replacement: AnyFunction
      ownTimeoutOf: (
        titles: readonly string[],
      ) => { offMs: number } | { countsPauses: true } | undefined
    }
  | undefined {
  const registrations: TestRegistration[] = []
  /** The function each replacement stands for: Bun refuses its test functions a receiver that is not its own. */
  const originals = new WeakMap<object, AnyFunction>()
  let fileDefaultMs: number | undefined
  /** The titles of the describe whose callback runs now: Bun runs each one after the file, or after the callback that registered it. */
  let suitePath: Title[] = []
  const isShort = (timeoutMs: number | undefined): timeoutMs is number =>
    timeoutMs !== undefined && timeoutMs > 0 && timeoutMs < limitMs

  /** Adds the title of a call to the path it is made in. A class or function can stand for its name. */
  const pathWith = (name: unknown, isTemplate: boolean): Title[] => [
    ...suitePath,
    { text: isFunction(name) ? name.name : String(name), isTemplate },
  ]

  /** Notes a test, and gives Bun the run's limit for a plain one with a timeout. */
  const registerTest = (call: unknown[], isDirect: boolean): unknown[] => {
    const callback = call.findLast(isFunction)
    if (callback === undefined) return call
    const { index, timeoutMs } = optionsOf(call)
    const ownMs = timeoutMs ?? fileDefaultMs
    const isPlain = isDirect && callback.length === 0
    registrations.push({ path: pathWith(call[0], !isDirect), ownMs, isPlain })
    return isPlain && isShort(ownMs) ? withLimit(call, index, limitMs) : call
  }

  /** Lets the tests that a describe's callback registers know their path. */
  const registerSuite = (call: unknown[], isDirect: boolean): unknown[] => {
    const index = call.findLastIndex(isFunction)
    const callback = call[index]
    if (!isFunction(callback)) return call
    const path = pathWith(call[0], !isDirect)
    return call.with(
      index,
      function enterSuite(this: unknown, ...row: unknown[]) {
        suitePath = path
        return Reflect.apply(callback, this, row)
      },
    )
  }

  /** Stands for one of Bun's functions, and for every function it hands out (`test.only`, `test.each(table)`). */
  const replace = (
    original: AnyFunction,
    register: typeof registerTest,
    isDirect = true,
  ): AnyFunction => {
    const replaceHandedOut = (value: unknown): unknown =>
      isFunction(value) ? replace(value, register, false) : value
    const replacement = new Proxy(original, {
      apply: (target, receiver: unknown, call: unknown[]) =>
        replaceHandedOut(
          Reflect.apply(
            target,
            isFunction(receiver)
              ? (originals.get(receiver) ?? receiver)
              : receiver,
            // A table for `each`, or a condition for `if`, registers nothing yet.
            Array.isArray(call[0]) ? call : register(call, isDirect),
          ),
        ),
      get(target, name) {
        const value: unknown = Reflect.get(target, name, target)
        // `call`, `apply` and `bind` of the function itself keep their meaning.
        return Object.hasOwn(Function.prototype, name)
          ? value
          : replaceHandedOut(value)
      },
    })
    originals.set(replacement, original)
    return replacement
  }

  /** Notes the default the file sets for its later tests; Bun keeps it, for every form left as it is. */
  const noteDefault = (owner: unknown, name: string): void => {
    if (typeof owner !== 'object' || owner === null) return
    const original: unknown = Reflect.get(owner, name)
    if (!isFunction(original)) return
    Reflect.set(owner, name, (timeoutMs: unknown) => {
      if (typeof timeoutMs === 'number') fileDefaultMs = timeoutMs
      return Reflect.apply(original, owner, [timeoutMs])
    })
  }

  const test: unknown = Reflect.get(bunTest, 'test')
  const describe: unknown = Reflect.get(bunTest, 'describe')
  if (!isFunction(test) || !isFunction(describe)) return undefined
  const replacement = replace(test, registerTest)
  Reflect.set(bunTest, 'test', replacement)
  Reflect.set(bunTest, 'it', replacement)
  Reflect.set(bunTest, 'describe', replace(describe, registerSuite))
  // A module that a preload froze keeps Bun's own functions.
  if (Reflect.get(bunTest, 'test') !== replacement) return undefined
  noteDefault(bunTest, 'setDefaultTimeout')
  noteDefault(Reflect.get(bunTest, 'jest'), 'setTimeout')
  return {
    replacement,
    ownTimeoutOf(titles) {
      if (!registrations.some(({ ownMs }) => isShort(ownMs))) return undefined
      const asked = registrations.filter(
        ({ path }) =>
          path.length === titles.length &&
          path.every((title, index) => canRead(title, titles[index]!)),
      )
      const [first] = asked
      if (first && asked.every(({ ownMs }) => !isShort(ownMs))) return undefined
      // Two tests that the titles can name must agree, and a test nobody saw registered says nothing certain.
      return isShort(first?.ownMs) &&
        asked.every((each) => each.isPlain && each.ownMs === first?.ownMs)
        ? { offMs: first.ownMs }
        : { countsPauses: true }
    },
  }
}
