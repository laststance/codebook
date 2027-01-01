import { harboursFor } from '../lib/harbours'

export async function getStaticProps() {
  const deepest = Math.max(...harboursFor(0).map(({ depth }) => depth))
  return { props: { deepest } }
}

export default function About({ deepest }: { deepest: number }) {
  return (
    <main>
      <h1>About</h1>
      <p>{deepest} m</p>
    </main>
  )
}
