import { notFound } from 'next/navigation'

export default async function Page(_props: { searchParams?: Promise<{ q?: string }> }) {
  notFound()
}
