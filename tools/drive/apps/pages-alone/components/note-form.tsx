import { useState } from 'react'

export function NoteForm({ harbour }: { harbour: number }) {
  const [note, setNote] = useState('')
  const send = async () => {
    const answer = await fetch('/api/notes', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ harbour, text: ' fog until noon ' }),
    })
    const kept = (await answer.json()) as { note: string }
    setNote(kept.note)
  }
  return (
    <>
      <button id="send" onClick={send}>
        Send the note
      </button>
      <output id="note">{note}</output>
    </>
  )
}
