import {
  BASH_SCRIPT_PROFILE,
  PHP_TEST_PROFILE,
  CHROME_EXTENSION_PROFILE,
  NODE_SCRIPT_PROFILE,
  NODE_SERVER_PROFILE,
  NODE_TEST_PROFILE,
  RUST_BIN_PROFILE,
  RUST_TEST_PROFILE,
  SWIFT_TEST_PROFILE,
} from '../constants'
import { StudyError } from '../errors'
import { sanitizeNodeScriptConfigurationForManifest } from '../nodeScriptConfigSchemas'
import type { ResourceContent } from '../resources'
import type { StudyRecord, StudyService } from '../service'

import { readMaskedJsonPage } from './readMaskedJsonPage'

/** What a prepared run was frozen as. */
type Prepared<Configuration> = {
  configurationHash: string
  configuration: Configuration
  descriptor: unknown
}

/** The manifest's fields when the whole configuration may be shown. */
function frozen<Configuration>(
  prepared: Prepared<Configuration> | undefined,
): Prepared<Configuration> | undefined {
  if (!prepared) return undefined
  const { configurationHash, configuration, descriptor } = prepared
  return { configurationHash, configuration, descriptor }
}

/** The same without the raw arguments, which may hold a secret; their number and the one-way hash stay. */
function frozenWithoutArguments<Configuration extends { args: string[] }>(
  prepared: Prepared<Configuration> | undefined,
) {
  if (!prepared) return undefined
  const { args, ...configuration } = prepared.configuration
  return {
    ...frozen(prepared),
    configuration: { ...configuration, argCount: args.length },
  }
}

/** What each profile froze; the ones whose runtime holds a manifest of its own have none here. */
const FROZEN: Readonly<
  Record<
    string,
    (record: StudyRecord, service: StudyService) => object | undefined
  >
> = {
  [NODE_TEST_PROFILE]: ({ nodePrepared }) =>
    nodePrepared && {
      ...frozen(nodePrepared),
      testFile: nodePrepared.configuration.testFile,
      testHash: nodePrepared.configuration.testHash,
      // The pre-history plan's Vitest root and why, once the check made it; the configuration and its hash stay the agent's.
      ...nodePrepared.execution?.summary,
    },
  [NODE_SERVER_PROFILE]: ({ nodeServer }) => frozen(nodeServer?.prepared),
  [NODE_SCRIPT_PROFILE]: ({ nodeScript }) =>
    nodeScript?.prepared && {
      ...frozen(nodeScript.prepared),
      configuration: sanitizeNodeScriptConfigurationForManifest(
        nodeScript.prepared.configuration,
      ),
    },
  [RUST_TEST_PROFILE]: ({ rustTest }) => frozen(rustTest?.prepared),
  [RUST_BIN_PROFILE]: ({ rustBin }) =>
    frozenWithoutArguments(rustBin?.prepared),
  [SWIFT_TEST_PROFILE]: ({ swiftTest }) => frozen(swiftTest?.prepared),
  [BASH_SCRIPT_PROFILE]: ({ bashScript }) =>
    frozenWithoutArguments(bashScript?.prepared),
  [PHP_TEST_PROFILE]: ({ phpTest }) => frozen(phpTest?.prepared),
  // One call: the configuration and its hash come from the same input states.
  [CHROME_EXTENSION_PROFILE]: (record, service) =>
    record.chromeExtension?.prepared && service.extensionManifestFields(record),
}

/**
 * Answers a run's `manifest` resource: what the run was started with, frozen once its preparation accepted it.
 *
 * Why it exists: every profile whose run resource names a `manifestUri` needs an answer behind it; one table holds them, so a new profile cannot be left out of a chain of branches unseen.
 * Called by {@link readRunPart}.
 *
 * @param service - Masks the learner's secrets in the answer.
 * @param record - The run.
 * @param page - The cursor of a later page, `pages/<hash>/<offset>`.
 * @returns The manifest's first or requested page.
 * @throws `EVIDENCE_UNAVAILABLE` before the run froze anything.
 * @example readRunManifest(service, record, undefined)
 */
export function readRunManifest(
  service: StudyService,
  record: StudyRecord,
  page: string | undefined,
): ResourceContent {
  const uri = service.uri(record.id, 'manifest')
  const fields = FROZEN[record.profile]?.(record, service)
  if (fields)
    return readMaskedJsonPage(
      service,
      uri,
      { profile: record.profile, ...fields },
      page,
    )
  const manifest = record.runtime?.view().manifest
  if (!manifest)
    throw new StudyError(
      'EVIDENCE_UNAVAILABLE',
      'The run has not frozen its source and scenario manifest.',
    )
  return {
    uri,
    mimeType: 'application/json',
    text: JSON.stringify(manifest),
  }
}
