export type Decision = { operator: string; at_ms: number }

export type Approvals = { required: number; decisions: Decision[] }

export function canApprove(
  approval: Approvals,
  requester: string,
  operator: string | null,
) {
  return (
    operator !== null &&
    operator !== requester &&
    approval.decisions.length < approval.required &&
    !approval.decisions.some(vote => vote.operator === operator)
  )
}

export function ApprovalStatus({
  approval,
  label,
  operator,
}: {
  approval: Approvals
  label: string
  operator?: string | null
}) {
  if (approval.required === 0) return null
  const remaining = approval.required - approval.decisions.length
  const youApproved =
    operator != null &&
    approval.decisions.some(vote => vote.operator === operator)
  return (
    <div className="space-y-1 text-sm text-muted">
      <p>
        {label} · {approval.decisions.length} of {approval.required}
      </p>
      {approval.required <= 8 && (
        <div aria-hidden="true" className="flex gap-1">
          {Array.from({ length: approval.required }, (_, index) => (
            <span
              key={index}
              className={`h-1.5 w-4 rounded-full ${index < approval.decisions.length ? 'bg-positive' : 'bg-line'}`}
            />
          ))}
        </div>
      )}
      {remaining > 0 && (
        <p>
          {youApproved
            ? `Your vote is recorded. ${remaining} more ${remaining === 1 ? 'approval is' : 'approvals are'} required.`
            : `${remaining} more ${remaining === 1 ? 'approval is' : 'approvals are'} required from other operators.`}
        </p>
      )}
      {approval.decisions.length > 0 && (
        <ul>
          {approval.decisions.map(vote => (
            <li key={vote.operator}>
              Approved by {vote.operator} ·{' '}
              {new Date(vote.at_ms).toLocaleString()}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
