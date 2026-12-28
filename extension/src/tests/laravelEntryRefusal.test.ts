import assert from 'node:assert/strict'
import { test } from 'node:test'

import { laravelEntryRefusal } from '../utils/laravelEntryRefusal'

/** The sentence a visitor reads for a status, or nothing for a page the run starts from. */
const sentenceFor = (
  visitor: Parameters<typeof laravelEntryRefusal>[0]['visitor'],
  answer: Parameters<typeof laravelEntryRefusal>[0]['answer'],
  entryPath = '/orders',
): string | undefined =>
  laravelEntryRefusal({ entryPath, answer, visitor })?.message

// Value: protects=an application below the opened folder, whose runs use no saved session, is told a way that works: the sign-in inside the run; fails_when=its learner is sent to a setup, or to open the application's own folder, which holds no source that Codebook may cite; no_claim=the sign-in itself
test('a guest of an application below the opened folder is told to sign in inside the run', () => {
  // Arrange / Act
  const sentence = sentenceFor('guest-below-root', { status: 403 })
  // Assert
  assert.equal(
    sentence,
    "The page /orders answered 403 for a visitor who is not signed in. A run below the opened folder's root uses no saved session. If the page needs a sign-in, begin at the sign-in page and type the password into the editor's box; the run goes on to this page only where the application changes pages without loading a document, as Inertia and wire:navigate do. Otherwise open the application as you usually do to see whether it runs, then start again.",
  )
})

// Value: protects=a setup opens for every sign-in page a browser can show, also one that leads to another site or refuses a request without a form, and stops at one that is broken; fails_when=an identity provider's redirect ends the setup, or its window opens on an error; no_claim=what the learner does there
test('the window for a sign-in refuses only a page that is not there, fails or leads to https', () => {
  // Arrange
  const answers = [
    { status: 200 },
    { status: 302, location: { isOwn: false, path: '/authorize' } },
    { status: 403 },
    { status: 419 },
    { status: 404 },
    { status: 503, exception: 'Service Unavailable' },
    {
      status: 301,
      location: { isOwn: false, path: '/login', isOverHttps: true as const },
    },
  ]
  // Act
  const sentences = answers.map((answer) =>
    sentenceFor('setup', answer, '/login'),
  )
  // Assert
  assert.deepEqual(sentences, [
    undefined,
    undefined,
    undefined,
    undefined,
    'The application has no page at /login (404). Declare the path as its address bar shows it. A route that belongs to a domain of its own (`Route::domain`) has no page at localhost.',
    'The page /login answered 503: Service Unavailable. Open the application as you usually do to see whether it runs, then start again.',
    "The page /login answered 301, a redirect to its own address over https, and PHP's web server speaks http only. The application forces https, for example with `URL::forceScheme('https')`: it has to leave that out on this machine, as with `php artisan serve`. Then start again.",
  ])
})

// Value: protects=a learner whose page has no built scripts reads the two commands that make them, not a word about signing in; fails_when=Laravel's sentence for Vite or for Laravel Mix is not known, or another failure is answered with a build; no_claim=that the build succeeds
test('a page that misses its built assets is answered with the build, for Vite and for Laravel Mix', () => {
  // Arrange
  const exceptions = [
    'Vite manifest not found at: public/build/manifest.json',
    'Unable to locate file in Vite manifest: resources/js/a.js',
    'Mix manifest not found at: public/mix-manifest.json',
    'Unable to locate Mix file: /js/a.js',
    'No manifest of the ship',
  ]
  // Act
  const sentences = exceptions.map((exception) =>
    sentenceFor('guest', { status: 500, exception }),
  )
  // Assert
  assert.equal(
    sentences[0],
    'The page /orders answered 500 for a visitor who is not signed in: Vite manifest not found at: public/build/manifest.json. The page needs its built assets: run `npm install` and `npm run build` in the folder of the application, then start again.',
  )
  assert.deepEqual(
    sentences.map((sentence) => sentence?.includes('`npm run build`')),
    [true, true, true, true, false],
  )
})

// Value: protects=a learner who copied `.env.example` and opens a page with a session reads the one command that is missing, in a run and in the setup of a saved session; fails_when=Laravel's sentence for a missing key is answered with a look at the application or with a sign-in; no_claim=an application that hides its errors (APP_DEBUG=false), whose run names the empty key in its notes
test('a page that fails for want of the application key is answered with the command that makes one', () => {
  // Arrange
  const answer = {
    status: 500,
    exception:
      'Illuminate\\Encryption\\MissingAppKeyException: No application encryption key has been specified.',
  }
  // Act
  const sentences = [
    sentenceFor('guest', answer),
    sentenceFor('setup', answer, '/login'),
  ]
  // Assert
  assert.deepEqual(sentences, [
    'The page /orders answered 500 for a visitor who is not signed in: Illuminate\\Encryption\\MissingAppKeyException: No application encryption key has been specified. The application has no key: run `php artisan key:generate` in the folder of the application, then start again.',
    'The page /login answered 500: Illuminate\\Encryption\\MissingAppKeyException: No application encryption key has been specified. The application has no key: run `php artisan key:generate` in the folder of the application, then start again.',
  ])
})

// Value: protects=a token in the declared path stands in no sentence of the chat; fails_when=the query's value is told; no_claim=a secret in the path itself
test('the sentence keeps the values of a query to itself', () => {
  // Arrange / Act
  const sentence = sentenceFor(
    'saved-session',
    { status: 404 },
    '/invite?code=made-up-code',
  )
  // Assert
  assert.equal(
    sentence,
    'The application has no page at /invite?code=<redacted> with your saved session (404). Declare the path as its address bar shows it while you are signed in. A route that belongs to a domain of its own (`Route::domain`) has no page at localhost.',
  )
})
