import type { OperationPort } from '../../configuredOperations'

/** The pause state of an {@link OperationPort} in a test where nothing ever pauses; spread into the port under test. @example const port: OperationPort = { ...NEVER_HELD, pageCdp, … } */
export const NEVER_HELD: Pick<
  OperationPort,
  'isHeld' | 'lastResumeAtMs' | 'pagePauseCount'
> = {
  isHeld: () => false,
  lastResumeAtMs: () => Number.NEGATIVE_INFINITY,
  pagePauseCount: () => 0,
}
