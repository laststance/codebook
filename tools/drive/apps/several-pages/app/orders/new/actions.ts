'use server'

import { revalidatePath } from 'next/cache'
import { redirect } from 'next/navigation'

import { addOrder } from '../../../lib/orders'

export async function createOrder(form: FormData) {
  const title = String(form.get('title'))
  const count = Number(form.get('count'))
  const order = addOrder(title, count)
  revalidatePath('/orders')
  redirect(`/orders?added=${order.id}`)
}
