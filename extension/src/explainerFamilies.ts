// Written by scripts/write-explainer-families.mjs from skills/codebook/explainer-families.mjs. Do not edit: run that script.

/**
 * What this version knows of one place of a figure's record; a list has the form of its items.
 * - `fields`: an object with these fields and no others
 * - `named`: an object whose names the author chose, all of one form
 * - `byType`: an object that names its form in `type`
 * - none of them: a value that is not looked into
 */
export type WikiFigureForm = {
  readonly fields?: Readonly<Record<string, WikiFigureForm>>
  readonly named?: WikiFigureForm
  readonly byType?: Readonly<Record<string, WikiFigureForm>>
}

/** The modules of the skill that draw the figures of a Wiki page, by their names in `skills/codebook`. */
export const WIKI_FIGURE_MODULES: readonly string[] = [
  'explainer-patterns.mjs',
  'explainer-families.mjs',
  'explainer-kit.mjs',
  'explainer-lines.mjs',
  'explainer-models.mjs',
]
/** The reference files that tell a chat how to choose and to write a figure of a Wiki page, by their names in the skill's `references` folder. */
export const WIKI_FIGURE_REFERENCES: readonly string[] = [
  'explainer-patterns.md',
  'explainer-models.md',
]

const SHARED_1 = {
  byType: {
    number: { fields: { type: {}, id: {}, label: {}, min: {}, max: {}, step: {}, start: {}, unit: {} } },
    clock: { fields: { type: {}, id: {}, label: {}, min: {}, max: {}, step: {}, start: {}, unit: {} } },
  },
}
const SHARED_2 = {
  named: {
    fields: {
      from: {},
      rows: {},
      columns: {
        named: {},
      },
    },
  },
}
const SHARED_3 = {
  byType: {
    timeline: {
      fields: {
        type: {},
        from: {},
        to: {},
        unit: {},
        lanes: {
          fields: {
            label: {},
            marks: { fields: { rows: {}, at: {}, text: {}, when: {}, tone: {} } },
            spans: { fields: { rows: {}, from: {}, to: {}, text: {}, when: {}, tone: {} } },
          },
        },
      },
    },
    bars: { fields: { type: {}, rows: {}, label: {}, size: {}, to: {}, text: {}, tone: {} } },
    prose: { fields: { type: {}, text: {} } },
  },
}
const SHARED_4 = {
  fields: {
    id: {},
    kind: {},
    title: {},
    point: {},
    sources: { fields: { path: {}, line: {}, has: {} } },
    simplifies: {},
    inputs: SHARED_1,
    lists: {
      named: {},
    },
    tables: SHARED_2,
    values: {
      named: {},
    },
    show: SHARED_3,
    say: { fields: { when: {}, text: {}, tone: {} } },
    expect: { fields: { with: {}, is: {} } },
  },
}
const SHARED_5 = {
  fields: {
    id: {},
    kind: {},
    title: {},
    point: {},
    sources: { fields: { path: {}, line: {}, has: {} } },
    simplifies: {},
    inputs: SHARED_1,
    cases: {
      fields: {
        id: {},
        values: { fields: { is: {}, label: {} } },
      },
    },
    lists: {
      named: {},
    },
    tables: SHARED_2,
    values: {
      named: {},
    },
    show: SHARED_3,
    say: { fields: { when: {}, text: {}, tone: {} } },
    expect: { fields: { with: {}, is: {} } },
  },
}

/** Each kind of figure a Wiki page can hold, with what this version knows of its record. */
export const WIKI_FIGURE_FORMS: Readonly<Record<string, WikiFigureForm>> = {
  'decision-table': {
    fields: {
      id: {},
      kind: {},
      title: {},
      point: {},
      conditions: { fields: { id: {}, label: {}, path: {}, line: {}, has: {} } },
      rows: { fields: { when: {}, result: {}, path: {}, line: {}, has: {}, inferred: {} } },
    },
  },
  'code-step-tour': {
    fields: {
      id: {},
      kind: {},
      title: {},
      point: {},
      parts: { fields: { id: {}, label: {}, path: {}, line: {}, has: {} } },
      steps: { fields: { from: {}, to: {}, label: {}, path: {}, line: {}, has: {}, endLine: {}, text: {}, otherPath: {}, inferred: {} } },
    },
  },
  'numbered-callouts': {
    fields: {
      id: {},
      kind: {},
      title: {},
      point: {},
      code: { fields: { path: {}, line: {}, endLine: {} } },
      callouts: { fields: { line: {}, has: {}, text: {}, inferred: {} } },
    },
  },
  'live-figure': SHARED_4,
  'reactive-document': SHARED_4,
  'simulation': SHARED_4,
  'small-multiples': SHARED_5,
  'side-by-side-mechanism': SHARED_5,
}
