'use client'

import { useState } from 'react'

export function SecondForm() {
  const [note, setNote] = useState('Waiting')
  function send(event: React.FormEvent) {
    event.preventDefault()
    const sent = 'Sent'
    setNote(sent)
  }
  return (
    <form onSubmit={send}>
      <p className="note">{note}</p>
      <button type="submit">Send</button>
    </form>
  )
}
