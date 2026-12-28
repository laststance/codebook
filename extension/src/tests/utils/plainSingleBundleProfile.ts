import { StudyError } from '../../errors'
import { EXPO_WEB_SINGLE_BUNDLE_PROFILE } from '../../expoWebSingleBundleProfile'
import type { SingleBundleProfile } from '../../singleBundleProfile'

/** Ends a read or seal with an error that names the reason in `details`. */
const refuse = (reason: string, details: Record<string, unknown> = {}) =>
  new StudyError(
    'REACT_SCRIPTS_SEAL_FAILED',
    reason,
    reason,
    undefined,
    undefined,
    { reason, ...details },
  )

/**
 * A single-bundle profile with Metro's bundle selection and map rebasing, whose refusals name the reason reached and nothing else.
 *
 * Why it exists: the single-bundle capture and limits tests tell refusals apart by `details.reason` (`map-limit` also carries `limit` and `limitValue`; `map-unreadable` carries `problem`), not by one adapter's wording. Used by those tests.
 */
export const PLAIN_SINGLE_BUNDLE_PROFILE: SingleBundleProfile = {
  refusals: {
    outsidePackage: () => refuse('outside-package'),
    ambiguousSource: () => refuse('ambiguous-source'),
    nodeModules: () => refuse('node-modules'),
    unmappedLine: () => refuse('unmapped-line'),
    mapLimit: (limit, limitValue) => refuse('map-limit', { limit, limitValue }),
    mapUnreadable: (problem) => refuse('map-unreadable', { problem }),
    sourceChanged: () => refuse('source-changed'),
    notInEntryBundle: () => refuse('not-in-entry-bundle'),
  },
  selectBundleScript: EXPO_WEB_SINGLE_BUNDLE_PROFILE.selectBundleScript,
  resolveMapUrl: EXPO_WEB_SINGLE_BUNDLE_PROFILE.resolveMapUrl,
}
