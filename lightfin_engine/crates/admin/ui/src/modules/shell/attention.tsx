import { createContext, useContext, useEffect, useMemo, useState } from 'react'
import { Link } from 'wouter'

import { scrollToHash } from '../../hooks/useHashScroll'

export type AttentionItem = {
  id: string
  tone: 'action' | 'waiting'
  title: string
  detail: string
  href: string
}

type Api = {
  setAttention: (source: string, items: AttentionItem[]) => void
}

const Frame = createContext<Api | null>(null)
const AttentionItems = createContext<AttentionItem[]>([])

function sameItems(left: AttentionItem[], right: AttentionItem[]) {
  return JSON.stringify(left) === JSON.stringify(right)
}

export function OperatorProvider({ children }: { children: React.ReactNode }) {
  const [bySource, setBySource] = useState<Record<string, AttentionItem[]>>({})
  const api = useMemo<Api>(
    () => ({
      setAttention(source, items) {
        setBySource(current => {
          const previous = current[source] ?? []
          if (sameItems(previous, items)) return current
          return { ...current, [source]: items }
        })
      },
    }),
    [],
  )
  const attention = Object.values(bySource).flat()
  return (
    <Frame.Provider value={api}>
      <AttentionItems.Provider value={attention}>
        {children}
      </AttentionItems.Provider>
    </Frame.Provider>
  )
}

export function useAttention(source: string, items: AttentionItem[]) {
  const api = useContext(Frame)
  const serialized = JSON.stringify(items)
  useEffect(() => {
    api?.setAttention(source, JSON.parse(serialized) as AttentionItem[])
    return () => api?.setAttention(source, [])
  }, [api, serialized, source])
}

export function NeedsAttention() {
  const items = useContext(AttentionItems)
  const actions = items.filter(item => item.tone === 'action')
  const waiting = items.filter(item => item.tone === 'waiting')
  if (items.length === 0) return null
  return (
    <section
      aria-label="Open decisions"
      className="mt-6 space-y-4 rounded-md border border-line bg-panel p-4"
    >
      <div>
        <h2 className="text-lg font-bold">Open decisions</h2>
        <p className="mt-1 text-sm text-muted">
          Approvals exclude the person who made the request. Each person can
          vote once.
        </p>
      </div>
      {actions.length > 0 && (
        <DecisionList heading="Needs you" items={actions} />
      )}
      {waiting.length > 0 && (
        <DecisionList heading="Waiting on others" items={waiting} />
      )}
    </section>
  )
}

function DecisionList({
  heading,
  items,
}: {
  heading: string
  items: AttentionItem[]
}) {
  return (
    <div className="space-y-2">
      <h3 className="text-sm font-medium text-muted">{heading}</h3>
      <ul className="space-y-2">
        {items.map(item => (
          <li key={item.id}>
            <Link
              href={item.href}
              className="font-medium underline"
              onClick={() => scrollToHash(item.href)}
            >
              {item.title}
            </Link>
            <p className="text-sm text-muted">{item.detail}</p>
          </li>
        ))}
      </ul>
    </div>
  )
}
