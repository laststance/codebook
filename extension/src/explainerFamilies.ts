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
  'explainer-expressions.mjs',
  'explainer-lines.mjs',
  'explainer-models.mjs',
  'explainer-structure.mjs',
  'explainer-comparing.mjs',
  'explainer-reading.mjs',
  'explainer-practising.mjs',
]
/** The reference files that tell a chat how to choose and to write a figure of a Wiki page, by their names in the skill's `references` folder. */
export const WIKI_FIGURE_REFERENCES: readonly string[] = [
  'explainer-patterns.md',
  'explainer-models.md',
  'explainer-structure.md',
  'explainer-comparing.md',
  'explainer-reading.md',
  'explainer-practising.md',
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
      rows: { fields: { when: {}, result: {}, cannotHappen: {}, path: {}, line: {}, has: {}, inferred: {} } },
    },
  },
  'code-step-tour': {
    fields: {
      id: {},
      kind: {},
      title: {},
      point: {},
      parts: { fields: { id: {}, label: {}, path: {}, line: {}, has: {} } },
      steps: { fields: { from: {}, to: {}, label: {}, path: {}, line: {}, has: {}, endLine: {}, text: {}, startedBy: {}, otherPath: {}, inferred: {} } },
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
  'annotated-file-tree': {
    fields: {
      id: {},
      kind: {},
      title: {},
      point: {},
      files: {
        fields: {
          path: {},
          role: {},
          line: {},
          has: {},
          source: { fields: { path: {}, line: {}, has: {} } },
          inferred: {},
        },
      },
    },
  },
  'component-tree': {
    fields: {
      id: {},
      kind: {},
      title: {},
      point: {},
      components: { fields: { id: {}, name: {}, in: {}, path: {}, line: {}, has: {}, text: {}, inferred: {} } },
      props: {},
    },
  },
  'call-tree': {
    fields: {
      id: {},
      kind: {},
      title: {},
      point: {},
      calls: { fields: { id: {}, name: {}, in: {}, path: {}, line: {}, has: {}, text: {}, inferred: {} } },
    },
  },
  'stack-diagram': {
    fields: {
      id: {},
      kind: {},
      title: {},
      point: {},
      places: { fields: { id: {}, label: {} } },
      parts: { fields: { id: {}, name: {}, in: {}, role: {}, path: {}, line: {}, has: {} } },
      links: { fields: { from: {}, to: {}, label: {}, path: {}, line: {}, has: {}, inferred: {} } },
    },
  },
  'dependency-structure-matrix': {
    fields: {
      id: {},
      kind: {},
      title: {},
      point: {},
      modules: { fields: { label: {}, paths: {} } },
    },
  },
  'ui-to-code-map': {
    fields: {
      id: {},
      kind: {},
      title: {},
      point: {},
      areas: { fields: { id: {}, label: {}, in: {}, beside: {}, path: {}, line: {}, has: {}, endLine: {}, text: {}, inferred: {} } },
    },
  },
  'semantic-zoom': {
    fields: {
      id: {},
      kind: {},
      title: {},
      point: {},
      levels: {
        fields: {
          label: {},
          boxes: { fields: { id: {}, label: {}, text: {}, path: {}, line: {}, has: {}, opens: {}, inferred: {} } },
          arrows: { fields: { from: {}, to: {}, label: {}, path: {}, line: {}, has: {}, inferred: {} } },
          code: { fields: { path: {}, line: {}, endLine: {} } },
        },
      },
    },
  },
  'before-after-toggle': {
    fields: {
      id: {},
      kind: {},
      title: {},
      point: {},
      commit: {},
      oldPath: {},
      code: { fields: { path: {}, line: {}, endLine: {} } },
      before: {},
      after: {},
      inferred: {},
    },
  },
  'literate-diff': {
    fields: {
      id: {},
      kind: {},
      title: {},
      point: {},
      commit: {},
      parts: { fields: { title: {}, text: {}, change: {}, path: {}, line: {}, has: {}, endLine: {}, oldPath: {}, inferred: {} } },
    },
  },
  'comparison-matrix': {
    fields: {
      id: {},
      kind: {},
      title: {},
      point: {},
      things: { fields: { id: {}, label: {}, path: {}, line: {}, has: {}, endLine: {} } },
      rows: {
        fields: {
          property: {},
          cells: { fields: { thing: {}, value: {}, path: {}, line: {}, has: {}, absent: {}, inferred: {} } },
        },
      },
    },
  },
  'treemap': {
    fields: {
      id: {},
      kind: {},
      title: {},
      point: {},
      root: {},
      measure: {},
      depth: {},
      parts: { fields: { part: {}, text: {}, path: {}, line: {}, has: {}, inferred: {} } },
      leaveOut: {},
    },
  },
  'linked-highlighting': {
    fields: {
      id: {},
      kind: {},
      title: {},
      point: {},
      text: {},
      code: { fields: { path: {}, line: {}, endLine: {} } },
      links: {
        fields: {
          words: {},
          pieces: { fields: { line: {}, has: {}, nth: {} } },
          inferred: {},
        },
      },
    },
  },
  'pseudocode': {
    fields: {
      id: {},
      kind: {},
      title: {},
      point: {},
      code: { fields: { path: {}, line: {}, endLine: {} } },
      steps: { fields: { line: {}, has: {}, endLine: {}, text: {}, inferred: {} } },
    },
  },
  'details-on-demand': {
    fields: {
      id: {},
      kind: {},
      title: {},
      point: {},
      text: {},
      details: { fields: { words: {}, path: {}, line: {}, has: {}, endLine: {}, text: {}, inferred: {} } },
    },
  },
  'variable-level-of-detail': {
    fields: {
      id: {},
      kind: {},
      title: {},
      point: {},
      code: { fields: { path: {}, line: {}, endLine: {} } },
      parts: { fields: { line: {}, has: {}, text: {}, inferred: {} } },
    },
  },
  'type-expansion': {
    fields: {
      id: {},
      kind: {},
      title: {},
      point: {},
      declarations: { fields: { path: {}, line: {}, has: {} } },
      notes: { fields: { type: {}, field: {}, text: {}, inferred: {} } },
    },
  },
  'faded-worked-example': {
    fields: {
      id: {},
      kind: {},
      title: {},
      point: {},
      steps: {},
      examples: {
        fields: {
          title: {},
          lines: { fields: { path: {}, line: {}, has: {}, why: {}, inferred: {} } },
        },
      },
    },
  },
  'railroad-diagram': {
    fields: {
      id: {},
      kind: {},
      title: {},
      point: {},
      rules: { fields: { name: {}, is: {}, path: {}, line: {}, has: {}, text: {}, inferred: {} } },
      samples: { fields: { text: {}, fits: {} } },
    },
  },
  'quiz': {
    fields: {
      id: {},
      kind: {},
      title: {},
      point: {},
      question: {},
      code: { fields: { path: {}, line: {}, endLine: {} } },
      right: { fields: { text: {}, path: {}, line: {}, has: {}, inferred: {} } },
      wrong: { fields: { text: {}, why: {}, inferred: {} } },
    },
  },
  'parsons-problem': {
    fields: {
      id: {},
      kind: {},
      title: {},
      point: {},
      task: {},
      code: { fields: { path: {}, line: {}, endLine: {} } },
      pieces: { fields: { id: {}, line: {}, has: {}, endLine: {}, why: {}, inferred: {} } },
      anyOrder: { fields: { pieces: {}, inferred: {} } },
    },
  },
  'scene-player': {
    fields: {
      id: {},
      kind: {},
      title: {},
      point: {},
      things: { fields: { id: {}, label: {}, path: {}, line: {}, has: {} } },
      scenes: {
        fields: {
          text: {},
          path: {},
          line: {},
          has: {},
          arrows: { fields: { from: {}, to: {}, label: {} } },
          holds: {
            named: {},
          },
          inferred: {},
        },
      },
    },
  },
  'scrollytelling': {
    fields: {
      id: {},
      kind: {},
      title: {},
      point: {},
      parts: { fields: { heading: {}, text: {}, path: {}, line: {}, has: {}, endLine: {}, inferred: {} } },
    },
  },
}
