import { OrderForm } from '../../components/order-form'

export const dynamic = 'force-dynamic'

export default async function SlowPage() {
  await new Promise((resolve) => setTimeout(resolve, 25_000))
  return <OrderForm />
}
