import { REACT_SERVER_COPY_URL_START } from '../constants'

/**
 * Says whether a script address is one of React's fabricated server-module copies (`about://React/Server/webpack-internal:///(rsc)/./…?<n>`), which js-debug also binds an editor breakpoint in (spike finding F1).
 * Called by {@link ConfiguredBrowserRun} to tell a copy hit from the real module's first hit.
 * @param scriptUrl - A paused script's address, if known.
 * @returns `true` for an address that begins as a copy's does.
 * @example
 * isReactServerCopyUrl('about://React/Server/webpack-internal:///(rsc)/./app/components/table.tsx?107') // => true
 * isReactServerCopyUrl('webpack-internal:///(rsc)/./app/components/table.tsx') // => false
 */
export function isReactServerCopyUrl(scriptUrl: string | undefined): boolean {
  return scriptUrl !== undefined && REACT_SERVER_COPY_URL_START.test(scriptUrl)
}
