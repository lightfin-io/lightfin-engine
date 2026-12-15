import { Link } from 'wouter'

import { useInvitations } from '../invitations/useInvitations'
import { useMarkets } from '../markets/useMarkets'
import { useRecovery } from '../recovery/useRecovery'

const linkClass = (active: boolean) =>
  `rounded-md border px-3 py-1.5 ${
    active
      ? 'border-positive text-ink'
      : 'border-line bg-panel hover:border-muted'
  }`

export function AppNav() {
  const markets = useMarkets()
  const recovery = useRecovery()
  const invitations = useInvitations()
  const links = [
    { href: '/', label: 'Cluster' },
    ...(markets.visible ? [{ href: '/markets', label: 'Markets' }] : []),
    ...(recovery.present ? [{ href: '/recovery', label: 'Recovery' }] : []),
    ...(invitations.present
      ? [{ href: '/invitations', label: 'Invitations' }]
      : []),
  ]
  if (links.length < 2) return null
  return (
    <nav aria-label="Sections" className="mt-5 flex flex-wrap gap-2 text-sm">
      {links.map(link => (
        <Link key={link.href} href={link.href} className={linkClass}>
          {link.label}
        </Link>
      ))}
    </nav>
  )
}
