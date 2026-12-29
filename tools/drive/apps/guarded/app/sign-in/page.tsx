import { cookies } from 'next/headers'
import { redirect } from 'next/navigation'

async function signIn() {
  'use server'
  const jar = await cookies()
  jar.set('visitor', 'made-up-session-0001', { httpOnly: true })
  redirect('/orders')
}

export default function SignIn() {
  return (
    <main>
      <h1>Sign in</h1>
      <form action={signIn}>
        <button id="sign-in">Sign in</button>
      </form>
    </main>
  )
}
