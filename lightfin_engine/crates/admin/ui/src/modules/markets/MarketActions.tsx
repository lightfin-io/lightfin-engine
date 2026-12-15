import { ApprovalStatus, canApprove } from '../../components/ApprovalStatus'
import { Button } from '../../components/Button'
import { StatusTable } from '../../components/StatusTable'
import { MarketParameters } from './MarketParameters'
import { operations, rejections } from './model'
import { useMarkets } from './useMarkets'

export function MarketActions() {
  const { view, offline, sending, approve } = useMarkets()
  if (!view?.can_manage || view.recent_actions.length === 0) return null
  return (
    <section aria-labelledby="market-actions-title" className="space-y-3">
      <h3 id="market-actions-title" className="font-semibold">
        Recent market actions
      </h3>
      <StatusTable
        headingId="market-actions-title"
        columns={[
          'Action',
          'Operator',
          'Submitted',
          'Outcome',
          'Committed WAL',
        ]}
      >
        {view.recent_actions.map(({ submission, committed }) => {
          const action = submission.action
          const approval = submission.approval
          const market =
            action.action === 'list'
              ? action.definition.market_id
              : action.market_id
          return (
            <tr
              key={submission.request_id}
              id={`market-action-${submission.request_id}`}
              className="scroll-mt-8"
            >
              <th scope="row">
                {operations[action.action]} #{market}
                {!committed &&
                  approval.required > 0 &&
                  action.action === 'list' && (
                    <>
                      <p className="text-sm">{action.definition.symbol}</p>
                      <MarketParameters definition={action.definition} />
                    </>
                  )}
              </th>
              <td>{submission.operator}</td>
              <td>{new Date(submission.submitted_at_ms).toLocaleString()}</td>
              <td
                className={
                  committed?.outcome === 'rejected' ? 'text-warning' : ''
                }
              >
                {committed === null
                  ? approval.decisions.length < approval.required
                    ? 'Awaiting approval'
                    : 'Pending commit'
                  : committed.outcome === 'applied'
                    ? `Committed · ${committed.status}`
                    : `Rejected · ${rejections[committed.reason] ?? committed.reason}`}
                <ApprovalStatus
                  approval={approval}
                  label="Approvals"
                  operator={view.operator}
                />
                {!committed &&
                  canApprove(approval, submission.operator, view.operator) && (
                    <Button
                      disabled={offline || sending}
                      onClick={() => void approve(submission.request_id)}
                    >
                      Approve {operations[action.action].toLowerCase()} #
                      {market}
                    </Button>
                  )}
              </td>
              <td className="font-mono">{committed?.wal_sequence ?? '—'}</td>
            </tr>
          )
        })}
      </StatusTable>
    </section>
  )
}
