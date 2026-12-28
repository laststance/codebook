import {
  COMPARING_EXAMPLE_EARLIER,
  COMPARING_EXAMPLE_SOURCES,
} from './comparingExampleSources'
import {
  COMPARING_RECORDS,
  SHOP_EARLIER,
  SHOP_SOURCES,
} from './comparingRecords'
import {
  DOOR_CALLOUTS,
  DOOR_SOURCES,
  DOOR_TABLE,
  DOOR_TOUR,
  type ExplainerRecord,
} from './explainerRecords'
import { MODEL_RECORDS, MODEL_SOURCES } from './modelRecords'
import { ALARM_SOURCES, PRACTISE_RECORDS } from './practiseRecords'
import {
  HARBOUR_SOURCES,
  READING_EXAMPLE_SOURCES,
  READING_RECORDS,
} from './readingRecords'
import { STRUCTURE_EXAMPLE_SOURCES } from './structureExampleSources'
import { READING_ROOM, STRUCTURE_RECORDS } from './structureRecords'

/** The samples of one family of Explainer Patterns. */
type ExplainerSamples = {
  /** One record of each kind that Codebook draws; together they hold every type of a part. */
  records: readonly ExplainerRecord[]
  /** The invented project the records cite. */
  sources: Record<string, string[]>
  /** Files for the examples of the family's reference, where the cited pieces alone are no source its checks can read. */
  exampleSources?: Record<string, string[]>
  /** The files at earlier commits, by the commit's hash, for a family that compares versions: both the records and the examples may name them. */
  earlier?: Record<string, Record<string, string[]>>
}

/** The samples of each family by its module: what the tests of `explainerFamilies.test.ts` and of the page guide are run with. A new family adds one line. */
export const EXPLAINER_SAMPLES: Readonly<Record<string, ExplainerSamples>> = {
  'explainer-lines.mjs': {
    records: [DOOR_TABLE, DOOR_TOUR, DOOR_CALLOUTS],
    sources: DOOR_SOURCES,
  },
  'explainer-models.mjs': { records: MODEL_RECORDS, sources: MODEL_SOURCES },
  'explainer-structure.mjs': {
    records: STRUCTURE_RECORDS,
    sources: READING_ROOM,
    exampleSources: STRUCTURE_EXAMPLE_SOURCES,
  },
  'explainer-comparing.mjs': {
    records: COMPARING_RECORDS,
    sources: SHOP_SOURCES,
    exampleSources: COMPARING_EXAMPLE_SOURCES,
    earlier: { ...SHOP_EARLIER, ...COMPARING_EXAMPLE_EARLIER },
  },
  'explainer-reading.mjs': {
    records: READING_RECORDS,
    sources: HARBOUR_SOURCES,
    exampleSources: READING_EXAMPLE_SOURCES,
  },
  'explainer-practising.mjs': {
    records: PRACTISE_RECORDS,
    sources: ALARM_SOURCES,
  },
}
