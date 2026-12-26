import {
  PlaybackController,
  type PlaybackDependencies,
} from '../../playbackController'
import type { RecordingStore } from '../../recordingStore'
import type { StudyService } from '../../service'

/**
 * Binds actual saved files and protocol controls to a synthetic renderer; native host presentation is tested separately.
 * @param service - The service whose player this becomes.
 * @param store - The recordings it plays.
 * @param present - How the pane shows a moment; at once when left out.
 * @returns The player.
 * @example installPlayback(service, store)
 */
export function installPlayback(
  service: StudyService,
  store: RecordingStore,
  present: PlaybackDependencies['present'] = async (
    _bundle,
    signal,
  ): Promise<void> => {
    signal.throwIfAborted()
  },
) {
  service.recordings = store
  const controller = new PlaybackController({
    load: async (studyId) => ({ index: await store.read(studyId) }),
    frame: (studyId, hash) => store.readFrame(studyId, hash),
    present,
    invalidate() {},
    changed() {},
    save: (bundle) =>
      store.savePreference({
        version: 1,
        workspaceKey: store.workspaceKey,
        studyId: bundle.studyId,
        positionMs: bundle.projection.positionMs,
      }),
    manualTicks: true,
  })
  service.playbackController = controller
  return controller
}
