/** A page with a password of the application's own and the ways over another site. */
export default function StartPage() {
  return (
    <main>
      <h1>Sign in</h1>
      <input id="password" type="password" name="password" />
      <a id="by-script" href="/leave?way=script">
        With the other site
      </a>
      <a id="by-form" href="/leave?way=form">
        With the other site, which posts back
      </a>
      <a id="to-page" href="/leave?way=script&to=/arrived">
        With the other site, back to a page
      </a>
      <a id="stays" href="/leave?way=stays">
        With a site that waits for somebody
      </a>
    </main>
  )
}
