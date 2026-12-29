import type { Protocol } from 'devtools-protocol'

import type { Cdp } from '../runtimeSupport/cdp'
import { isDomainOfHost } from '../runtimeSupport/utils/isDomainOfHost'
import { isSecretName } from '../utils/isSecretName'
import { secretsOfCookies } from '../utils/secretsOfCookies'

/** Whether a cookie's name says that it holds a secret; a long one is sent in numbered pieces. Called by {@link SessionCookies.hideHeld}. @example isSecretCookieName('sb-made-up-auth-token.0') // => true */
const isSecretCookieName = (name: string): boolean =>
  isSecretName(name.replace(/\.\d+$/, ''))

/** What {@link SessionCookies} needs from the run. */
type SessionCookiesOptions = {
  /** Whether a text only names a page of the application, which stays readable. */
  isPageAddress(text: string): boolean
  /** The origins the application is served at. */
  origins(): readonly string[]
  /** Hides texts from now on wherever the run is read or saved. */
  register(secrets: readonly string[]): Promise<void>
}

/**
 * Hides the visitor's session before a pause of the server is shown.
 *
 * Why it exists: the code that a server stop pauses in holds the session under names that say nothing (`const visitor = request.cookies.get('sid')?.value`). A session that this very code is making is in no cookie yet and stays readable there, as every new value does.
 * Made by {@link ConfiguredBrowserRun} for a version 3 run with such a stop.
 * @example
 * const session = new SessionCookies(options)
 * await session.hideHeld(cdp) // before a pause of the server is read
 */
export class SessionCookies {
  constructor(private readonly options: SessionCookiesOptions) {}

  /**
   * Hides the visitor's session before a pause of the server is read: the cookies that a page's script cannot read, and those whose name says a secret, since some sign-in libraries keep the session where a script can read it. The others are the application's own notes, a cart for example, which the learner may ask about.
   * @throws When the browser does not answer; the pause is not shown then.
   */
  async hideHeld(cdp: Pick<Cdp, 'requestQuietly'>): Promise<void> {
    const cookies = await this.cookiesOf(cdp)
    await this.hide(
      cookies
        .filter(({ httpOnly, name }) => httpOnly || isSecretCookieName(name))
        .map(({ value }) => value),
    )
  }

  /**
   * Hides every cookie before a pause in the project's proxy or middleware is shown. The request's own come with the browser's: after an action that signs in, Next's server passes the new session on before the browser has it.
   * @param served - The cookies of the request that the paused code serves, as one header.
   * @throws When the browser does not answer; the pause is not shown then.
   * @example await session.hideAll(cdp, 'sid=made-up-session-0001; theme=dark') // hides made-up-session-0001
   */
  async hideAll(
    cdp: Pick<Cdp, 'requestQuietly'>,
    served: string,
  ): Promise<void> {
    const cookies = await this.cookiesOf(cdp)
    await this.hide([
      ...served
        .split(';')
        .map((pair) => pair.slice(pair.indexOf('=') + 1).trim()),
      ...cookies.map(({ value }) => value),
    ])
  }

  /**
   * Asks the browser for the cookies of the application, also for those that go to a part of it alone (`Path=/api`), which no question about the page that stands would name.
   * Read quietly: the journal keeps no answer that holds a cookie.
   */
  private async cookiesOf(
    cdp: Pick<Cdp, 'requestQuietly'>,
  ): Promise<Protocol.Network.Cookie[]> {
    const { cookies } = await cdp.requestQuietly('Storage.getCookies', {})
    const hosts = this.options
      .origins()
      .map((origin) => new URL(origin).hostname)
    return cookies.filter(({ domain }) =>
      hosts.some((host) => isDomainOfHost(domain, host)),
    )
  }

  private async hide(cookies: readonly string[]): Promise<void> {
    const secrets = secretsOfCookies(cookies, (text) =>
      this.options.isPageAddress(text),
    )
    if (secrets.length > 0) await this.options.register(secrets)
  }
}
