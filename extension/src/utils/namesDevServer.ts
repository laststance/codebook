/**
 * Says whether a file that laravel-vite-plugin wrote is that of the dev server at an address.
 *
 * Why it exists: every Vite of a project writes into the same files, `public/hot` with its address alone and the fonts manifest with an address in each `url()`. What names the run's own address is the run's; anything else belongs to a dev server of the learner.
 * Called by {@link ForeignDevFiles} in Vite's process and by {@link HotFileKeeper} once that is gone.
 *
 * @param text - What the file holds.
 * @param address - The dev server's address without a slash at its end.
 * @returns Whether the address stands there whole: `http://127.0.0.1:5173` is not in `http://127.0.0.1:51730`.
 * @example namesDevServer('http://127.0.0.1:5173', 'http://127.0.0.1:5173') // => true
 */
export function namesDevServer(text: string, address: string): boolean {
  return `${text}/`.includes(`${address}/`)
}
