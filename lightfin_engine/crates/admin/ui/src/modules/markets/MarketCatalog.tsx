import { Badge } from '../../components/Badge'
import { Button } from '../../components/Button'
import { StatusTable } from '../../components/StatusTable'
import { MarketParameters } from './MarketParameters'
import { useMarkets } from './useMarkets'

export function MarketCatalog() {
  const { view, disabled, offline, start } = useMarkets()
  if (!view?.catalog) return null
  const stale = offline || view.catalog_stale
  return (
    <StatusTable
      headingId="markets-title"
      columns={[
        'Market',
        'Status',
        'Definition',
        ...(view.can_manage ? ['Actions'] : []),
      ]}
    >
      {view.catalog.markets.map(market => (
        <tr key={market.market_id}>
          <th scope="row">
            {market.symbol}{' '}
            <span className="text-muted">#{market.market_id}</span>
          </th>
          <td>
            <Badge
              label={market.status}
              tone={
                market.status === 'active'
                  ? 'good'
                  : market.status === 'paused'
                    ? 'warn'
                    : 'muted'
              }
            />
          </td>
          <td>
            <MarketParameters definition={market} />
          </td>
          {view.can_manage && (
            <td>
              <div className="flex gap-2">
                {market.status === 'active' && (
                  <Button
                    disabled={disabled || stale}
                    onClick={() =>
                      start({
                        action: 'pause',
                        market_id: market.market_id,
                      })
                    }
                  >
                    Pause
                  </Button>
                )}
                {market.status === 'paused' && (
                  <>
                    <Button
                      disabled={disabled || stale}
                      onClick={() =>
                        start({
                          action: 'resume',
                          market_id: market.market_id,
                        })
                      }
                    >
                      Resume
                    </Button>
                    <Button
                      disabled={disabled || stale}
                      onClick={() => {
                        if (
                          window.confirm(
                            `Retire ${market.symbol} permanently? Its book must be empty.`,
                          )
                        )
                          start({
                            action: 'retire',
                            market_id: market.market_id,
                          })
                      }}
                    >
                      Retire
                    </Button>
                  </>
                )}
              </div>
            </td>
          )}
        </tr>
      ))}
    </StatusTable>
  )
}
