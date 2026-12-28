import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

/** The skill folder of this checkout; tests run from `dist/tests`, so the path climbs from `dist/tests/utils`. */
const SKILL_FOLDER = join(__dirname, '..', '..', '..', 'skills', 'codebook')

/** One family of Explainer Patterns, as `explainer-families.mjs` lists it. */
export type ExplainerFamily = {
  module: string
  reference: string
  since: number
  kinds: ReadonlyMap<string, unknown>
  styles: string
  script: () => string
}

/**
 * Loads the families of Explainer Patterns the Wiki publisher draws.
 * Called by the tests that hold for every family, and by {@link loadExplainerFamily}.
 * @param skillFolder - The skill whose list is read; this checkout's when omitted.
 * @returns The families in the order of the list.
 * @example (await loadExplainerFamilies()).map(({ module }) => module) // => ['explainer-lines.mjs', 'explainer-models.mjs', …]
 */
export async function loadExplainerFamilies(
  skillFolder = SKILL_FOLDER,
): Promise<readonly ExplainerFamily[]> {
  const { EXPLAINER_FAMILIES } = (await import(
    pathToFileURL(join(skillFolder, 'explainer-families.mjs')).href
  )) as { EXPLAINER_FAMILIES: readonly ExplainerFamily[] }
  return EXPLAINER_FAMILIES
}

/**
 * Tells the newest version of a page's `explainers` field, in which every sample and every field may be drawn.
 * Called by the tests that draw a record of each family.
 * @returns The version `explainer-patterns.mjs` draws at most.
 * @example await newestExplainerVersion() // => 4
 */
export async function newestExplainerVersion(): Promise<number> {
  const { EXPLAINER_VERSION } = (await import(
    pathToFileURL(join(SKILL_FOLDER, 'explainer-patterns.mjs')).href
  )) as { EXPLAINER_VERSION: number }
  return EXPLAINER_VERSION
}

/**
 * Loads one family by its module.
 * Called by the tests of a family for its script and its styles.
 * @param module - The family's module.
 * @returns The family.
 * @throws When no family of the list has this module.
 * @example (await loadExplainerFamily('explainer-models.mjs')).script()
 */
export async function loadExplainerFamily(
  module: string,
): Promise<ExplainerFamily> {
  const family = (await loadExplainerFamilies()).find(
    (listed) => listed.module === module,
  )
  if (!family) throw new Error(`${module} is no family of the list.`)
  return family
}
