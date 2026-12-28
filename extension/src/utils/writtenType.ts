import type { OneBasedLine } from '../domainTypes'

/** How closely the parts of a written type hold together; a type stands in brackets where something beside it binds closer. */
export const TYPE_BINDING = {
  /** A function or a condition: its signs reach to its end. */
  open: 0,
  /** `A | B` */
  choice: 1,
  /** `A & B` */
  both: 2,
  /** `keyof A`, `readonly A[]` */
  operator: 3,
  /** One name, a text, or what stands in brackets. */
  single: 4,
} as const

/** A name in a written type that can stand for another type. */
export type TypeName = {
  /** As it is written, with the names before it: `Ship`, `types.Ship`. */
  name: string
  /** The place of its first character in the text. */
  at: number
  /** How closely what stands beside it binds ({@link TYPE_BINDING}): a type put in its place needs brackets when it holds together less. */
  binding: number
  /** The types it is given: `Row` in `Page<Row>`. */
  given: () => readonly TypeShape[]
}
/** A type as its source writes it, on one line and without comments, what can be a secret hidden. */
export type WrittenType = {
  text: string
  names: readonly TypeName[]
  /** How closely its own parts hold together ({@link TYPE_BINDING}). */
  binding: number
}
/** A field of a type as its declaration writes it. */
export type TypeField = {
  /** The name; `[key: string]` for every name, and an empty text for what is called itself. */
  name: string
  /** The words that say whose it is: `static`, `private`, `protected`. */
  marks: readonly string[]
  isOptional: boolean
  isReadonly: boolean
  /** Whether it is a function a class or a struct holds, and no field. */
  isMethod: boolean
  /** Whether a colon stands between the two: `run: () => void` holds a function, `run(): void` is one. */
  hasColon: boolean
  /** The type behind the name; an empty text where none is written. */
  type: WrittenType
  line: OneBasedLine
}
/** What a type is made of. Every part keeps the text it is written with. */
export type TypeShape = WrittenType & { line: OneBasedLine } & (
    | { form: 'fields'; fields: readonly TypeField[] }
    /** The cases of an `enum`. */
    | { form: 'cases'; fields: readonly TypeField[] }
    /** All of its parts together: `A & B`, or an interface with those it extends before its own fields. */
    | { form: 'all'; parts: readonly TypeShape[]; doesOwnWin: boolean }
    /** One of its parts: `A | B`. */
    | { form: 'one'; parts: readonly TypeShape[] }
    | { form: 'name'; name: string; given: readonly TypeShape[] }
    /** The names of the fields of a type: `keyof A`. */
    | { form: 'keys'; of: TypeShape }
    /** One text, `'id'`; without its value where it can be a secret. */
    | { form: 'literal'; value: string | undefined }
    /** What is calculated, or not understood here. */
    | { form: 'text' }
  )
/** A type a source declares. */
export type SourceType = {
  name: string
  /** The line its name stands on, counted from 1. */
  line: OneBasedLine
  /** The names of the types it is given, each with what stands for one that is left out. */
  parameters: readonly { name: string; default: TypeShape | undefined }[]
  shape: TypeShape
}
/** Where a name leads that its file does not declare. */
export type TypeWay =
  /** To what another module calls `exported`: `default`, or `*` for all of it. The module is named as the source names it: `./ship`, and in Rust its path as seen from the file, `crate::ship`. */
  | { kind: 'module'; specifier: string; exported: string }
  /** To another file of the project, or of the same folder, that declares it as `exported`; which one, only the figure's author can say. */
  | { kind: 'project' | 'folder'; exported: string }
/** The types a source declares, and where the names lead that it uses. */
export type SourceTypes = {
  /** Whether Codebook reads the types of this file's language; of any other one it knows nothing, also not that there is none. */
  isKnownLanguage: boolean
  /** Whether the source could be read at all; a file with a mistake in its syntax cannot. */
  isRead: boolean
  /** The type whose declaration begins on a line. */
  at: (line: OneBasedLine) => SourceType | undefined
  /** The type a name stands for on a line; `undefined` where the source declares none, or several that are not one. */
  named: (name: string, line: OneBasedLine) => SourceType | undefined
  /** The lines on which a type begins. */
  lines: readonly number[]
  /** Where a name leads that the source does not declare, as it is meant on a line; `undefined` for one of the language or of a library. */
  wayOf: (name: string, line: OneBasedLine) => TypeWay | undefined
  /** What the source gives to others under a name: a type of its own, or a way to another module. Several ways for a name that may stand in any of them (`export * from`). In Rust the name of a module the file writes out stands before it: `tests::Ship`. */
  given: (exported: string) => readonly (SourceType | TypeWay)[]
}
