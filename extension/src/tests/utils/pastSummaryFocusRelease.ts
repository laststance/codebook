import { SUMMARY_FOCUS_RELEASE_WAIT_MS } from '../../constants'

/** Waits past the bound in which a hidden summary's report that it lost the focus can still arrive, so a focus command that was going to run has run. @example await pastSummaryFocusRelease() */
export function pastSummaryFocusRelease(): Promise<void> {
  return new Promise((resolve) =>
    setTimeout(resolve, SUMMARY_FOCUS_RELEASE_WAIT_MS + 150),
  )
}
