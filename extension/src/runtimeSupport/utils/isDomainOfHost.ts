/**
 * Says whether the browser sends a cookie of this domain to a host.
 *
 * Why it exists: Codebook's own Chrome can keep cookies of other sites too, such as those of a sign-in provider, and only the application's count.
 * Called by {@link appCookieKindOf} after a sign-in was set up, and by {@link SessionCookies} before a pause of the server is shown.
 * @param domain - The domain as CDP writes it: with a leading dot for a cookie that goes to that domain and all below it, without one for a cookie of exactly that host.
 * @param host - The host, for example `localhost`.
 * @example
 * isDomainOfHost('.example.test', 'app.example.test') // => true
 * isDomainOfHost('example.test', 'app.example.test') // => false
 */
export function isDomainOfHost(domain: string, host: string): boolean {
  if (domain.startsWith('.'))
    return host === domain.slice(1) || host.endsWith(domain)
  return host === domain
}
