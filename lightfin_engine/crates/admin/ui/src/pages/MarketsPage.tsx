import { useHashScroll } from '../hooks/useHashScroll'
import { ListMarketForm } from '../modules/markets/ListMarketForm'
import { MarketActions } from '../modules/markets/MarketActions'
import { MarketCatalog } from '../modules/markets/MarketCatalog'
import { useMarkets } from '../modules/markets/useMarkets'

export function MarketsPage() {
  const { view, offline, visible, pending } = useMarkets()
  useHashScroll(visible)
  if (!view || !visible) return null
  const stale = offline || view.catalog_stale
  return (
    <section
      id="markets"
      className="mt-8 scroll-mt-8 space-y-4"
      aria-labelledby="markets-title"
    >
      <header>
        <h2 id="markets-title" className="text-lg font-bold">
          Markets
        </h2>
        {view.catalog ? (
          <p className="text-sm text-muted">
            Catalog at WAL {view.catalog.wal_sequence}
            {stale ? ' · Stale' : ''}
          </p>
        ) : view.catalog_configured ? (
          <p className="text-sm text-muted">
            Waiting for a committed market catalog.
          </p>
        ) : null}
      </header>
      {offline && (
        <p className="text-sm text-warning">
          Market status is disconnected. Retrying automatically.
        </p>
      )}
      {view.can_manage && (
        <p className="text-sm text-muted">
          Pause a market and cancel all resting orders before retiring it. A
          pause still allows cancellations. Use the venue ingress gate to stop
          every customer command. Retirement permanently reserves the market ID
          and symbol. You cannot approve your own market action.
        </p>
      )}
      {pending && (
        <p className="text-sm text-warning">
          A market action is still open. List, pause, resume, and retire stay
          disabled until that action is approved and committed.
        </p>
      )}
      <MarketCatalog />
      <ListMarketForm />
      <MarketActions />
    </section>
  )
}
