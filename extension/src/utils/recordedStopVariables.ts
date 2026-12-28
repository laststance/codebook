import {
  REPLAY_DEBUG_TEXT_LIMIT_CHARS,
  STOP_REPLAY_MAX_ELEMENTS,
  STOP_REPLAY_MAX_VALUE_CHARS,
  STOP_REPLAY_MAX_VARIABLES,
  STOP_REPLAY_VALUES_TOO_LONG,
} from '../constants'
import type { ReplayDebugSnapshot } from '../replayDebugSchemas'

import { cutTextToLength } from './cutTextToLength'

const TOO_MANY = 'More variables stood here than Codebook records.'

/** A variable of a paused program as its debugger of Codebook's own shows it, masked already. */
type StopVariable = { name: string; value: string; type: string }

/** A scope of the paused function as the editor shows it; `unavailable` says why nothing stands in it. */
type StopScope = {
  name: string
  variables: readonly StopVariable[]
  unavailable?: string
}

/**
 * The variables of one snapshot as its flat list, within the bounds of a recorded stop: what is recorded first has its place.
 *
 * Why it exists: a stop can show far more than a history can keep, so what the article asks for has to be recorded before the rest, and a value that found no room has to say so.
 * Filled by {@link buildBashStopSnapshot} and {@link buildPhpStopSnapshot}, which decide the order.
 *
 * @example
 * const recorded = new RecordedStopVariables()
 * recorded.add([{ name: 'usage', value: '"deploy"', type: 'text' }])
 * recorded.list // => [{ name: 'usage', value: '"deploy"', type: 'text', children: [] }]
 */
export class RecordedStopVariables {
  readonly list: ReplayDebugSnapshot['variables'] = []
  private characters = 0
  private readonly indexes = new Map<StopVariable, number>()

  private readonly reserved: Set<StopVariable>

  /** @param reserved - Variables whose places and characters are kept free until they are recorded themselves. */
  constructor(reserved: readonly StopVariable[] = []) {
    this.reserved = new Set(reserved)
  }

  /** Gives the places of what is recorded in another form free. */
  release(): void {
    this.reserved.clear()
  }

  /** Records variables once each, as long as there is room beside the reserved ones; a reserved one always has it. */
  add(variables: readonly StopVariable[]): void {
    for (const variable of variables) {
      if (this.indexes.has(variable)) continue
      this.reserved.delete(variable)
      const places = STOP_REPLAY_MAX_VARIABLES - this.reserved.size
      if (this.list.length >= places) continue
      const { name, value, type } = variable
      const kept = [...this.reserved].reduce(
        (sum, other) => sum + other.value.length,
        this.characters + value.length,
      )
      const isKept = kept <= STOP_REPLAY_MAX_VALUE_CHARS
      if (isKept) this.characters += value.length
      this.indexes.set(variable, this.list.length)
      this.list.push({
        name: cutTextToLength(name, REPLAY_DEBUG_TEXT_LIMIT_CHARS),
        value: isKept
          ? cutTextToLength(value, REPLAY_DEBUG_TEXT_LIMIT_CHARS)
          : STOP_REPLAY_VALUES_TOO_LONG,
        type,
        children: [],
      })
    }
  }

  /**
   * Records the first elements or members of a recorded variable; a child stands after its parent in the list.
   * @param noteOf - Says that not all of them were recorded.
   */
  addChildren(
    parent: StopVariable,
    children: readonly StopVariable[],
    noteOf: (kept: number) => string,
  ): void {
    const index = this.indexes.get(parent)
    const recorded = index === undefined ? undefined : this.list[index]
    if (index === undefined || !recorded || children.length === 0) return
    const first = children.slice(0, STOP_REPLAY_MAX_ELEMENTS)
    this.add(first)
    const kept = this.indexesOf(first)
    const isWhole = kept.length === children.length
    this.list[index] = {
      ...recorded,
      children: kept,
      ...(isWhole ? {} : { unavailable: noteOf(kept.length) }),
    }
  }

  /** Says why a recorded variable has no children although it had some. */
  note(variable: StopVariable, unavailable: string): void {
    const recorded = this.list[this.indexes.get(variable) ?? -1]
    if (recorded) recorded.unavailable = unavailable
  }

  has(variable: StopVariable): boolean {
    return this.indexes.has(variable)
  }

  /** Gives a scope of the paused frame its recorded variables, and says when some found no place. */
  scope({
    name,
    variables,
    unavailable,
  }: StopScope): ReplayDebugSnapshot['frames'][number]['scopes'][number] {
    const kept = this.indexesOf(variables)
    const why =
      unavailable ?? (kept.length === variables.length ? undefined : TOO_MANY)
    return {
      name,
      variables: kept,
      ...(why === undefined ? {} : { unavailable: why }),
    }
  }

  private indexesOf(variables: readonly StopVariable[]): number[] {
    return variables.flatMap((variable) => this.indexes.get(variable) ?? [])
  }
}
