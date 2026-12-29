'use client'

import { useRouter } from 'next/navigation'

export function FirstForm() {
  const router = useRouter()
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault()
        router.push('/second')
      }}
    >
      <button type="submit">Next</button>
    </form>
  )
}
