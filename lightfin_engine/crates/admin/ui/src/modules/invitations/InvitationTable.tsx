import { ApprovalStatus, canApprove } from '../../components/ApprovalStatus'
import { Button } from '../../components/Button'
import { CopyButton } from '../../components/CopyButton'
import { StatusTable } from '../../components/StatusTable'
import { TextInput } from '../../components/TextInput'
import { invitationHint, rank } from './model'
import { useInvitations } from './useInvitations'

export function InvitationTable() {
  const {
    invitations,
    account,
    issued,
    setIssued,
    disabled,
    showHistory,
    toggleHistory,
    submit,
  } = useInvitations()
  if (!invitations || !account) return null
  const ordered = [...invitations].sort(
    (left, right) => rank[left.state] - rank[right.state],
  )
  const history = ordered.filter(
    invitation =>
      invitation.state === 'enrolled' || invitation.state === 'revoked',
  )
  const actionable = ordered.filter(
    invitation =>
      invitation.state === 'pending' || invitation.state === 'issued',
  )
  const rows = showHistory || actionable.length === 0 ? ordered : actionable
  return (
    <>
      {invitations.length === 0 && (
        <p className="text-sm text-muted">
          No invitations yet. Request one to enroll another operator.
        </p>
      )}
      {history.length > 0 && actionable.length > 0 && (
        <Button onClick={toggleHistory}>
          {showHistory
            ? 'Hide enrolled and revoked'
            : `Show enrolled and revoked (${history.length})`}
        </Button>
      )}
      {rows.length > 0 && (
        <StatusTable
          headingId="invitations-title"
          columns={['Account', 'Requested by', 'Status', 'Actions']}
        >
          {rows.map(invitation => {
            const { id, requester, approval, state } = invitation
            const ready = approval.decisions.length >= approval.required
            const mayIssue =
              requester.operator === account &&
              ready &&
              (state === 'pending' || state === 'issued')
            const action = `/${encodeURIComponent(id)}`
            const expires = invitation.expires_at_ms
            const expired = expires !== null && expires <= Date.now()
            return (
              <tr key={id} id={`invitation-${id}`} className="scroll-mt-8">
                <th scope="row">
                  {invitation.account}
                  {invitation.grants_invitations && (
                    <p className="text-sm text-muted">
                      Invitation administrator
                    </p>
                  )}
                </th>
                <td>
                  {requester.operator}
                  <p className="text-sm text-muted">
                    {new Date(requester.at_ms).toLocaleString()}
                  </p>
                </td>
                <td>
                  {state === 'pending'
                    ? ready
                      ? 'Ready to issue'
                      : 'Awaiting approval'
                    : state === 'issued' && expires
                      ? expires <= Date.now()
                        ? 'Expired'
                        : `Expires ${new Date(expires).toLocaleString()}`
                      : state === 'enrolled'
                        ? 'Enrolled'
                        : 'Revoked'}
                  <ApprovalStatus
                    approval={approval}
                    label="Approvals"
                    operator={account}
                  />
                  {invitationHint(invitation, account, ready, expired) && (
                    <p className="mt-1 text-sm text-muted">
                      {invitationHint(invitation, account, ready, expired)}
                    </p>
                  )}
                </td>
                <td>
                  {state === 'pending' &&
                    canApprove(approval, requester.operator, account) && (
                      <Button
                        disabled={disabled}
                        onClick={() =>
                          void submit(action + '/approve', () => {}, {
                            approve: true,
                          })
                        }
                      >
                        Approve invitation
                      </Button>
                    )}
                  {mayIssue && (
                    <div className="grid gap-2">
                      <Button
                        disabled={disabled}
                        onClick={() => {
                          if (
                            state === 'issued' &&
                            !window.confirm(
                              'Replace this invitation code? The current code stops working immediately.',
                            )
                          )
                            return
                          void submit(action + '/issue', async response => {
                            const { code } = await response.json()
                            setIssued({ id, code })
                          })
                        }}
                      >
                        {state === 'issued'
                          ? 'Replace invitation code'
                          : 'Issue invitation code'}
                      </Button>
                      {issued?.id === id && <IssuedCode code={issued.code} />}
                    </div>
                  )}
                </td>
              </tr>
            )
          })}
        </StatusTable>
      )}
    </>
  )
}

function IssuedCode({ code }: { code: string }) {
  return (
    <div className="grid gap-2">
      <label className="grid gap-1 text-sm text-muted">
        Share this code privately
        <TextInput className="font-mono" readOnly value={code} />
      </label>
      <CopyButton text={code} label="Copy code" />
      <p className="text-sm text-muted">
        Copy it now. It stays on this screen until you leave, and replacing it
        invalidates it. The code expires 24 hours after it is issued and works
        once.
      </p>
    </div>
  )
}
