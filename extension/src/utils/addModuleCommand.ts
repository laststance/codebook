/**
 * Builds the LLDB command that names a library before the program loads it, so a breakpoint in its code finds its line at once.
 * Called by {@link InlineLldbDebugAdapter} for a launch with a test bundle.
 * @param path - The library's absolute path.
 * @returns The command, the path quoted as LLDB's command line reads it.
 * @example addModuleCommand('/repo/My App/Tests') // => 'target modules add "/repo/My App/Tests"'
 */
export function addModuleCommand(path: string): string {
  return `target modules add "${path.replace(/[\\"`]/g, '\\$&')}"`
}
