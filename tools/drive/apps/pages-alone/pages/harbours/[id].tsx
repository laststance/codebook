import type { GetServerSidePropsContext } from 'next'

import { NoteForm } from '../../components/note-form'
import { harbourOf, type Harbour } from '../../lib/harbours'

export async function getServerSideProps({
  params,
}: GetServerSidePropsContext<{ id: string }>) {
  const harbour = await harbourOf(Number(params?.id))
  return harbour ? { props: { harbour } } : { notFound: true }
}

export default function HarbourPage({ harbour }: { harbour: Harbour }) {
  const title = `${harbour.name}, ${harbour.depth} m`
  return (
    <main>
      <h1>{title}</h1>
      <NoteForm harbour={harbour.id} />
    </main>
  )
}
