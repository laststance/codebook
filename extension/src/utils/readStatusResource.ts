import { CHAT_ANSWER_LIMIT_BYTES } from '../constants'
import type { InstanceId } from '../domainTypes'
import { StudyError } from '../errors'
import type { ResourceContent } from '../resources'
import type { StudyService } from '../service'

import { answerBytesOf, foldToFit } from './foldToFit'
import { maskLearnerSecretData } from './maskLearnerSecretData'
import { memberAt } from './memberAt'
import { readMaskedJsonPage } from './readMaskedJsonPage'

/** Parts the address of a member from the page a longer value was cut in, which follows it. */
const STATUS_PART = /^(.*?)(?:\/(pages\/[a-f0-9]{64}\/\d+))?$/

/**
 * Answers the whole status of this Codebook, or one part of it: what `codebook_status` leaves out so that a chat reads it at once ({@link leanStatusOf}).
 * Called by {@link readResource} for `codebook://<instance>/status` and the addresses below it, which `codebook_status` names.
 * @param service - The service whose status it is.
 * @param instanceId - The instance the address names; another one's address is refused.
 * @param below - What follows `/status` in the address, `''` for the whole.
 * @returns
 * - A part: its longest members as addresses of their own
 * - A single word, number or yes/no: an object with it under its name
 * - A single text longer than an answer: that object in pages, since nothing stands below its address
 *
 * The learner's secrets are masked in the part, not in the addresses.
 * @throws `STALE_INSTANCE` for another instance's address; `NOT_FOUND` for a part the status does not have; what {@link readMaskedJsonPage} throws for a stale page.
 * @example await readStatusResource(service, instanceId, '/profiles/rust-test') // the whole entry of that profile
 */
export async function readStatusResource(
  service: StudyService,
  instanceId: InstanceId,
  below: string,
): Promise<ResourceContent> {
  service.assertInstance(instanceId)
  const [, address = '', page] = STATUS_PART.exec(below) ?? []
  const path = address.split('/').slice(1).map(decodeURIComponent)
  const status = await service.status()
  const secretSnapshot = service.snapshotLearnerSecrets()
  const member = memberAt(status, path)
  const uri = `codebook://${instanceId}/status${address}`
  if (member === undefined)
    throw new StudyError(
      'NOT_FOUND',
      `The status has no part ${uri}. codebook_status names its parts in details.`,
    )
  const isSingle = typeof member !== 'object' || member === null
  const part = maskLearnerSecretData(
    isSingle ? { [path.at(-1) ?? '']: member } : member,
    secretSnapshot.secrets,
  )
  // A single text has no member that could give way to an address of its own.
  if (page || (isSingle && answerBytesOf(part) > CHAT_ANSWER_LIMIT_BYTES))
    return readMaskedJsonPage(service, uri, part, page, {
      secretSnapshot,
      alreadyMaskedPayload: true,
    })
  return {
    uri,
    mimeType: 'application/json',
    text: JSON.stringify(foldToFit(part, uri)),
    masked: true,
    maskedEpoch: secretSnapshot.epoch,
  }
}
