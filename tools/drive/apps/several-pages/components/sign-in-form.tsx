'use client'

import { useState } from 'react'

import { signIn } from '../app/sign-in/actions'

export function SignInForm() {
  const [name, setName] = useState('')
  const isReady = name.trim().length > 2
  return (
    <form action={signIn}>
      <input
        id="name"
        name="name"
        value={name}
        onChange={(event) => {
          const typed = event.target.value
          setName(typed)
        }}
      />
      <button id="sign-in" disabled={!isReady}>
        Sign in
      </button>
    </form>
  )
}
