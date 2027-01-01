import type { AppProps } from 'next/app'
import Link from 'next/link'

export default function App({ Component, pageProps }: AppProps) {
  const entries = Object.keys(pageProps).length
  return (
    <>
      <nav data-entries={entries}>
        <Link href="/">Harbours</Link>{' '}
        <Link id="to-about" href="/about">
          About
        </Link>
      </nav>
      <Component {...pageProps} />
    </>
  )
}
