/**
 * Tells how long the editor's grid has stood at the same sizes, so a layout the editor will not keep is given up instead of waited for.
 * {@link StudyWorkspace.rememberLayout} asks it while an applied layout settles.
 * @example
 * const otherSizes = new StandingLayout()
 * otherSizes.standsFor(layout, 500) // => false at the first read, true once the same layout was read 500 ms later
 */
export class StandingLayout {
  private standing?: { signature: string; sinceMs: number }

  /**
   * Reads the grid once more.
   * @param layout - The layout the editor answered.
   * @param boundMs - How long it has to stand.
   * @returns `true` when the same layout was read first at least `boundMs` ago; another layout starts the time anew.
   * @example otherSizes.standsFor(layout, STUDY_LAYOUT_STABLE_MISMATCH_MS)
   */
  standsFor(layout: unknown, boundMs: number): boolean {
    const signature = JSON.stringify(layout),
      nowMs = performance.now()
    if (this.standing?.signature === signature)
      return nowMs - this.standing.sinceMs >= boundMs
    this.standing = { signature, sinceMs: nowMs }
    return false
  }

  /** Forgets the sizes read so far, when the grid is another one. @example otherSizes.forget() */
  forget(): void {
    this.standing = undefined
  }
}
