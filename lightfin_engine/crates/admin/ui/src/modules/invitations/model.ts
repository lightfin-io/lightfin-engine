import {
  type Approvals,
  type Decision,
  canApprove,
} from '../../components/ApprovalStatus'
import type { AttentionItem } from '../shell/attention'

export type Invitation = {
  id: string
  account: string
  grants_invitations: boolean
  state: 'pending' | 'issued' | 'enrolled' | 'revoked'
  expires_at_ms: number | null
  requester: Decision
  approval: Approvals
}

export const rank = { pending: 0, issued: 1, enrolled: 2, revoked: 3 } as const

export function invitationHint(
  invitation: Invitation,
  account: string,
  ready: boolean,
  expired: boolean,
) {
  const requester = invitation.requester.operator === account
  if (invitation.state === 'pending' && !ready) {
    return requester
      ? 'Waiting for other invitation administrators. You issue the code after they approve.'
      : 'Approve this request if you know the person. The requester issues the code.'
  }
  if (invitation.state === 'pending' && ready) {
    return requester
      ? 'Approvals are complete. Issue a code and share it privately.'
      : 'The requester issues the code. You cannot issue it from this account.'
  }
  if (invitation.state === 'issued' && expired) {
    return requester
      ? 'This code has expired. Replace it to start a new 24-hour window.'
      : 'The issued code has expired. The requester can replace it.'
  }
  if (invitation.state === 'issued') {
    return requester
      ? 'Share the current code, or replace it to invalidate the old one.'
      : 'A code has been issued to the requester. It works once.'
  }
  return ''
}

export function invitationAttention(
  invitations: Invitation[],
  account: string,
): AttentionItem[] {
  const items: AttentionItem[] = []
  for (const invitation of invitations) {
    const href = `/invitations#invitation-${invitation.id}`
    const ready =
      invitation.approval.decisions.length >= invitation.approval.required
    if (
      invitation.state === 'pending' &&
      canApprove(invitation.approval, invitation.requester.operator, account)
    ) {
      items.push({
        id: invitation.id,
        tone: 'action',
        title: `Approve the invitation for ${invitation.account}`,
        detail: `${invitation.approval.decisions.length} of ${invitation.approval.required} approvals recorded.`,
        href,
      })
    } else if (
      invitation.requester.operator === account &&
      invitation.state === 'pending' &&
      ready
    ) {
      items.push({
        id: invitation.id,
        tone: 'action',
        title: `Issue the code for ${invitation.account}`,
        detail:
          'Approvals are complete. The code expires 24 hours after you issue it.',
        href,
      })
    } else if (
      invitation.requester.operator === account &&
      invitation.state === 'pending' &&
      !ready
    ) {
      items.push({
        id: invitation.id,
        tone: 'waiting',
        title: `Invitation for ${invitation.account} is waiting on other administrators`,
        detail: `${invitation.approval.decisions.length} of ${invitation.approval.required} approvals recorded.`,
        href,
      })
    }
  }
  return items
}
