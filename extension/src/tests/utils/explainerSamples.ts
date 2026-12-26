import {
  DOOR_CALLOUTS,
  DOOR_SOURCES,
  DOOR_TABLE,
  DOOR_TOUR,
  type ExplainerRecord,
} from './explainerRecords'
import { MODEL_RECORDS, MODEL_SOURCES } from './modelRecords'

/** The samples of one family of Explainer Patterns. */
type ExplainerSamples = {
  /** One record of each kind that Codebook draws; together they hold every type of a part. */
  records: readonly ExplainerRecord[]
  /** The invented project the records cite. */
  sources: Record<string, string[]>
  /** Files for the examples of the family's reference, where the cited pieces alone are no source its checks can read. */
  exampleSources?: Record<string, string[]>
}

/** The samples of each family by its module: what the tests of `explainerFamilies.test.ts` and of the page guide are run with. A new family adds one line. */
export const EXPLAINER_SAMPLES: Readonly<Record<string, ExplainerSamples>> = {
  'explainer-lines.mjs': {
    records: [DOOR_TABLE, DOOR_TOUR, DOOR_CALLOUTS],
    sources: DOOR_SOURCES,
  },
  'explainer-models.mjs': { records: MODEL_RECORDS, sources: MODEL_SOURCES },
}
