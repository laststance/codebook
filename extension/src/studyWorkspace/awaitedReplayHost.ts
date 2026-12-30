import type { StudyWorkspace } from '../studyWorkspace'

/**
 * What {@link AwaitedReplay} reads and calls on the workspace.
 *
 * Every member forwards to the live member of the same name at call time, so a test that replaces a workspace member is seen by the part. Built by {@link createAwaitedReplayHost}.
 */
export interface AwaitedReplayHost {
  readonly app: StudyWorkspace['app']
  readonly playback: StudyWorkspace['playback']
  readonly browserReplayShown: StudyWorkspace['browserReplayShown']
  readonly dropReplayViewport: StudyWorkspace['dropReplayViewport']
  readonly showLoadingApplication: StudyWorkspace['showLoadingApplication']
  readonly summarySurfaces: StudyWorkspace['summarySurfaces']
  readonly publish: StudyWorkspace['publish']
}

/**
 * Gives {@link AwaitedReplay} live access to the workspace members it does not own.
 *
 * Called once by the workspace's field initialiser; reaches private members with bracket access, which the type checker allows.
 *
 * @param workspace - The workspace the part belongs to.
 * @returns A host whose members read and call the workspace's members by name.
 * @example
 * private readonly awaitedReplay = new AwaitedReplay(createAwaitedReplayHost(this))
 */
export function createAwaitedReplayHost(
  workspace: StudyWorkspace,
): AwaitedReplayHost {
  return {
    get app() {
      return workspace['app']
    },
    get playback() {
      return workspace['playback']
    },
    browserReplayShown: () => workspace['browserReplayShown'](),
    dropReplayViewport: (): void => workspace['dropReplayViewport'](),
    showLoadingApplication: (): void => workspace['showLoadingApplication'](),
    get summarySurfaces() {
      return workspace['summarySurfaces']
    },
    publish: (): void => workspace['publish'](),
  }
}
