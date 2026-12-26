/**
 * The families of Explainer Patterns a Wiki page can hold: the one list. A new family is one module, one reference file, and one line here.
 *
 * To add one:
 * 1. Write its module after `explainer-lines.mjs`, from what `explainer-kit.mjs` has, and its reference: for each kind `## <kind>` with its fields and one invented example.
 * 2. Name it in {@link EXPLAINER_FAMILIES}, and give each kind its row in the table of `references/explainer-patterns.md`.
 * 3. Run `node extension/scripts/write-explainer-families.mjs`. The question guide, the setup of every editor and the package's content list read the families from there or from here.
 * 4. Add the hash of its script to `WIKI_FIGURE_SCRIPT_HASHES` (`src/constants.ts`); the hashes of released scripts stay.
 * 5. Give the tests one record of each kind (`src/tests/utils/explainerSamples.ts`): `explainerFamilies.test.ts` then checks the family as it checks every other.
 * 6. Give the Reader DOM check the family's page and its cases (`scripts/wiki-figures/`, `FIGURE_FAMILIES` in `scripts/wiki-reader-dom-qa.mjs`).
 *
 * What a family is:
 * - `module`, `reference`: its files, `skills/codebook/<module>` and `skills/codebook/references/<reference>`
 * - `since`: the first version of a page's `explainers` field that has it, so an older Codebook keeps its records with a notice
 * - `kinds`: each kind by its name on the Explainer Pattern page ({@link EXPLAINER_KINDS})
 * - `styles`, `script`: what a page that holds one of its figures gets, beside that of `explainer-lines.mjs`
 * - `isInEveryPage`: whether every page with a figure gets both; true for `explainer-lines.mjs` alone
 *
 * What a kind is:
 * - `fields`: the checks of its own fields, made with `explainer-kit.mjs`
 * - `check(record, read, report)`: what the fields say together and against the source, once each has its form; with `namesAllAtOnce` also beside other mistakes
 * - `draw(record, read)`: the body of the figure in its first state, with the sentence for a page without the script
 * - `explanationOf(record)`: the texts that count as explanation for the depth rule
 * - `wordsOf(record, read)`: words Codebook puts together itself, which are compared with what it hides
 * - `filesOf(record, paths)`: indexed files the figure reads beyond those the record names
 *
 * Read by `explainer-patterns.mjs` for each record, by `render-wiki.mjs` for a page's styles and scripts, by the package's content list, and by `scripts/write-explainer-families.mjs`, which writes what the extension has to know of it.
 */
import { formOf, identifier, TEXT_LIMITS, textOf } from './explainer-kit.mjs';
import { LINES } from './explainer-lines.mjs';
import { MODELS } from './explainer-models.mjs';

export const EXPLAINER_FAMILIES = [LINES, MODELS];

/** The modules of the skill that draw figures: the list, what the families share, each family, and the frame that reads a page's records. */
export const EXPLAINER_MODULES = ['explainer-patterns.mjs', 'explainer-families.mjs', 'explainer-kit.mjs', ...EXPLAINER_FAMILIES.map(({ module }) => module)];
/** The reference files that tell a chat how to choose and to write a pattern. */
export const EXPLAINER_REFERENCES = EXPLAINER_FAMILIES.map(({ reference }) => reference);
/** The fields of every record. */
const COMMON_FIELDS = { id: identifier, kind: textOf(TEXT_LIMITS.title), title: textOf(TEXT_LIMITS.title), point: textOf(TEXT_LIMITS.point) };
/** Every kind by its name, with its family, all its fields, and the form of its whole record ({@link formOf}). */
export const EXPLAINER_KINDS = new Map(EXPLAINER_FAMILIES.flatMap(family => [...family.kinds].map(([name, kind]) => {
  const fields = { ...COMMON_FIELDS, ...kind.fields };
  return [name, { ...kind, family, fields, form: formOf({ fields }) }];
})));
