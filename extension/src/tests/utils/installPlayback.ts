import { PlaybackController } from '../../playbackController'
import type { RecordingStore } from '../../recordingStore'
import type { StudyService } from '../../service'

/** Binds actual saved files and protocol controls to a synthetic renderer; native host presentation is tested separately. @example installPlayback(service, store) */
export function installPlayback(service: StudyService, store: RecordingStore) {
  service.recordings = store
  const controller = new PlaybackController({
    load: async (studyId) => ({ index: await store.read(studyId) }),
    frame: (studyId, hash) => store.readFrame(studyId, hash),
    present: async (_bundle, signal) => {
      signal.throwIfAborted()
    },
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
