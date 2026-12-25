/**
 * The rejection of a live picture that the Application pane did not paint within the paint bound, raised by {@link BrowserViewport.present}.
 * Why it exists: the picture was taken and is in the recording, only nobody can say that the pane showed it, so {@link ConfiguredBrowserRun} notes it as not confirmed and goes on, and tells it by this type from a failure that ends the run. The renderer paints nothing while another tab covers the pane, while the editor window is hidden, minimized or covered, or while the computer is too busy. The name stays `Error`.
 * @example
 * try {
 *   await browser.presentCapture(png, 'before')
 * } catch (error) {
 *   if (error instanceof UnpaintedApplicationError) String(error) // => 'Error: The picture was not shown: the Application pane painted no frame within 3 s. Keep …'
 * }
 */
export class UnpaintedApplicationError extends Error {
  /** @param waitedSeconds - The paint bound the picture waited for. */
  constructor(waitedSeconds: number) {
    super(
      `The picture was not shown: the Application pane painted no frame within ${waitedSeconds} s. Keep the editor window and the Application pane visible.`,
    )
  }
}
