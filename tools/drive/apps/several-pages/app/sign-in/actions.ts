'use server'

import { cookies } from 'next/headers'
import { redirect } from 'next/navigation'

import { SESSION } from '../../lib/session'

export async function signIn(form: FormData) {
  const name = String(form.get('name'))
  const store = await cookies()
  store.set(SESSION, name, { httpOnly: true })
  redirect('/orders')
}
