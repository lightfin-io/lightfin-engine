import { useHashScroll } from '../hooks/useHashScroll'
import { InvitationForm } from '../modules/invitations/InvitationForm'
import { InvitationTable } from '../modules/invitations/InvitationTable'
import { useInvitations } from '../modules/invitations/useInvitations'

export function InvitationsPage() {
  const { present } = useInvitations()
  useHashScroll(present)
  if (!present) return null
  return (
    <section
      id="invitations"
      aria-labelledby="invitations-title"
      className="mt-8 grid scroll-mt-8 gap-4"
    >
      <div>
        <h2 id="invitations-title" className="text-lg font-bold">
          Account invitations
        </h2>
        <p className="mt-1 max-w-3xl text-sm text-muted">
          Request an account, collect the required approvals, then issue a
          one-time code. Market and recovery access still comes from admin.json,
          not from this form. The saved approval count is fixed when the request
          is made.
        </p>
      </div>
      <InvitationForm />
      <InvitationTable />
    </section>
  )
}
