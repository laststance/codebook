import { StudyError } from '../errors'
import type { ResourceContent } from '../resources'
import type { StudyService } from '../service'

import { foldToFit } from './foldToFit'
import { maskLearnerSecretData } from './maskLearnerSecretData'
import { memberAt } from './memberAt'

/**
 * Answers the whole status of this Codebook, or one part of it: what `codebook_status` leaves out so that a chat reads it at once ({@link leanStatusOf}).
 * Called by {@link readResource} for `codebook://<instance>/status` and the addresses below it, which `codebook_status` names.
 * @param service - The service whose status it is.
 * @param instanceId - The instance the address names; another one's address is refused.
 * @param below - What follows `/status` in the address, `''` for the whole.
 * @returns The part, its longest members as addresses of their own; a single word, number or yes/no under its name, so the answer is an object too. The learner's secrets are masked in the part, not in the addresses.
 * @throws `STALE_INSTANCE` for another instance's address; `NOT_FOUND` for a part the status does not have.
 * @example await readStatusResource(service, instanceId, '/profiles/rust-test') // the whole entry of that profile
 */
export async function readStatusResource(
  service: StudyService,
  instanceId: string,
  below: string,
): Promise<ResourceContent> {
  service.assertInstance(instanceId)
  const path = below.split('/').slice(1).map(decodeURIComponent)
  const status = await service.status()
  const { epoch, secrets } = service.snapshotLearnerSecrets()
  const member = memberAt(status, path)
  const uri = `codebook://${instanceId}/status${below}`
  if (member === undefined)
    throw new StudyError(
      'NOT_FOUND',
      `The status has no part ${uri}. codebook_status names its parts in details.`,
    )
  const part =
    typeof member === 'object' && member !== null
      ? member
      : { [path.at(-1) ?? '']: member }
  return {
    uri,
    mimeType: 'application/json',
    text: JSON.stringify(foldToFit(maskLearnerSecretData(part, secrets), uri)),
    masked: true,
    maskedEpoch: epoch,
  }
}
