import { createServer } from 'node:http'

/** Where the made-up application signed-in-elsewhere looks for the service: another site for Chrome than localhost, not only another port. */
const PORT = 4555

/** What the service sends the visitor back with. Nothing of the page or of the address may stand in Codebook's files afterwards. */
const PROOF = { code: 'made-up-code-000001', state: 'made-up-state-00001' }

/** What of all this may stand nowhere in what a run tells. */
export const OTHER_SITE_TRACES = [
  ...Object.values(PROOF),
  `127.0.0.1:${PORT}`,
  'authorize?client',
  'Made-up sign-in service',
]

/** The ways the service answers: it leads back by a script or by a form that sends itself, or it waits for somebody. */
const ANSWERS = {
  script: (back) =>
    `<script>setTimeout(() => location.assign(${JSON.stringify(`${back}?${new URLSearchParams(PROOF)}`)}), 700)</script>`,
  form: (back) =>
    `<form method="post" action="${back}">${Object.entries(PROOF)
      .map(
        ([name, value]) =>
          `<input type="hidden" name="${name}" value="${value}">`,
      )
      .join(
        '',
      )}</form><script>setTimeout(() => document.forms[0].submit(), 700)</script>`,
  stays: () => '<p>Who are you?</p><input name="made-up-field">',
}

/** Serves a made-up sign-in service for one run. Called by drive.mjs for a scenario with `otherSite`. */
export async function serveOtherSite() {
  const server = createServer((request, response) => {
    const asked = new URL(request.url, `http://127.0.0.1:${PORT}`)
    const answer = ANSWERS[asked.searchParams.get('way')] ?? ANSWERS.stays
    response.setHeader('content-type', 'text/html; charset=utf-8')
    response.end(
      `<!doctype html><title>Made-up service</title><style>h1{animation:turn 1s linear infinite}@keyframes turn{to{transform:translateX(200px)}}</style><h1>Made-up sign-in service</h1>${answer(asked.searchParams.get('back'))}`,
    )
  })
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(PORT, '127.0.0.1', resolve)
  })
  return () => {
    server.closeAllConnections()
    server.close()
  }
}
