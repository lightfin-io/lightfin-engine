import {
  type Approvals,
  type Decision,
  canApprove,
} from '../../components/ApprovalStatus'
import type { AttentionItem } from '../shell/attention'
import type { CommandReviewJob } from './CommandReconciliation'

export const phases = {
  awaiting_launch_approval: 'Awaiting launch approval',
  queued: 'Queued',
  pausing_ingress: 'Pausing venue ingress',
  capturing: 'Capturing snapshot',
  replaying: 'Replaying committed WAL',
  rebuilding_projection: 'Rebuilding projection',
  reconciling: 'Reconciling against venue records',
  starting_isolated: 'Starting isolated cluster',
  checking_commands: 'Checking venue records',
  reviewing_commands: 'Reconciliation needs review',
  awaiting_approval: 'Awaiting ingress approval',
  approved: 'Ready to reopen ingress',
  reopening_ingress: 'Reopening ingress',
  complete: 'Complete',
  mismatch: 'Reconciliation mismatch',
  failed: 'Failed',
  ingress_uncertain: 'Ingress state uncertain',
}
export type Phase = keyof typeof phases
export const terminal = new Set<Phase>(['complete', 'mismatch', 'failed'])
export const planLabels = {
  restore_cluster: 'Restore cluster',
  rebuild_projection: 'Rebuild projection',
  pause_and_reconcile: 'Pause and reconcile',
}
export type PlanKind = keyof typeof planLabels
export type Comparison = {
  matched: number
  missing: number
  unexpected: number
  changed: number
}
export type Job = CommandReviewJob & {
  id: string
  plan: string
  kind: PlanKind
  phase: Phase
  requested: Decision
  launch_approval: Approvals
  ingress_approval: Approvals | null
  wal_sequence: string | null
  reconciliation: {
    expected_wal_sequence: string
    restored_wal_sequence: string
    open_orders: Comparison
    gateway_watermarks: Comparison
  } | null
  problem: string | null
  updated_at_ms: number
}
export type RecoveryView = {
  can_launch: boolean
  can_approve: boolean
  operator: string | null
  available: boolean
  plans: { name: string; kind: PlanKind }[]
  jobs: Job[]
}
export type LaunchRequest = { id: string; plan: string }

export const planHelp: Record<PlanKind, string> = {
  restore_cluster:
    'Restores an isolated cluster from an archive. Launch approval and ingress approval are separate. Customer ingress stays closed until the last approval.',
  rebuild_projection:
    'Rebuilds one venue projection from a captured commit. This does not close customer ingress.',
  pause_and_reconcile:
    'Closes customer order entry, captures the surviving quorum, and compares venue records with the engine. Ingress stays closed until the comparison is accepted and reopen approvals are recorded.',
}

export const tracks: Record<PlanKind, { label: string; phases: Phase[] }[]> = {
  pause_and_reconcile: [
    {
      label: 'Close ingress',
      phases: ['awaiting_launch_approval', 'queued', 'pausing_ingress'],
    },
    { label: 'Capture', phases: ['capturing', 'replaying'] },
    {
      label: 'Compare',
      phases: [
        'reconciling',
        'checking_commands',
        'reviewing_commands',
        'mismatch',
      ],
    },
    { label: 'Approve reopen', phases: ['awaiting_approval', 'approved'] },
    {
      label: 'Reopen',
      phases: ['reopening_ingress', 'ingress_uncertain', 'complete'],
    },
  ],
  restore_cluster: [
    { label: 'Approve launch', phases: ['awaiting_launch_approval', 'queued'] },
    { label: 'Replay', phases: ['capturing', 'replaying', 'reconciling'] },
    { label: 'Isolated cluster', phases: ['starting_isolated'] },
    {
      label: 'Review',
      phases: ['checking_commands', 'reviewing_commands', 'mismatch'],
    },
    { label: 'Approve reopen', phases: ['awaiting_approval', 'approved'] },
    {
      label: 'Reopen',
      phases: ['reopening_ingress', 'ingress_uncertain', 'complete'],
    },
  ],
  rebuild_projection: [
    { label: 'Launch', phases: ['awaiting_launch_approval', 'queued'] },
    { label: 'Capture', phases: ['capturing'] },
    { label: 'Replay', phases: ['replaying', 'rebuilding_projection'] },
    { label: 'Done', phases: ['complete'] },
  ],
}

export function nextStep(job: Job) {
  switch (job.phase) {
    case 'awaiting_launch_approval':
      return 'Waiting for launch approval from someone other than the requester.'
    case 'queued':
      return 'Queued for the recovery worker.'
    case 'pausing_ingress':
      return 'The venue adapter is closing customer ingress.'
    case 'capturing':
      return 'Capturing a voter from the surviving quorum.'
    case 'replaying':
      return 'Copying committed history into the job workspace.'
    case 'rebuilding_projection':
      return 'The venue adapter is rebuilding its projection.'
    case 'reconciling':
      return 'Comparing venue records with the recovered engine report.'
    case 'starting_isolated':
      return 'Starting an isolated cluster from the archive. Live ingress stays closed.'
    case 'checking_commands':
      return 'Checking venue records against recovered history.'
    case 'reviewing_commands':
      return 'Review each difference below. Resubmit is only available for a gateway’s next sequence. Resolve anything else in the venue, then recheck.'
    case 'awaiting_approval':
      return 'Verify receipts, executions, and cursors. Someone other than the requester approves reopening.'
    case 'approved':
      return 'Approvals are complete. The worker rechecks the venue, then reopens ingress.'
    case 'reopening_ingress':
      return 'The venue adapter is reopening customer ingress.'
    case 'complete':
      return job.kind === 'rebuild_projection'
        ? 'The projection rebuild finished.'
        : 'This job finished.'
    case 'failed':
      return 'This job stopped. Inspect its workspace log before launching the plan again.'
    case 'ingress_uncertain':
      return 'The reopen attempt was interrupted. Verify whether ingress is open before launching another job for this plan.'
    case 'mismatch':
      return ''
  }
}

export function recoveryAttention(view: RecoveryView): AttentionItem[] {
  const items: AttentionItem[] = []
  for (const job of view.jobs) {
    const href = `/recovery#recovery-job-${job.id}`
    if (
      view.can_approve &&
      job.phase === 'awaiting_launch_approval' &&
      canApprove(job.launch_approval, job.requested.operator, view.operator)
    ) {
      items.push({
        id: `${job.id}-launch`,
        tone: 'action',
        title: `Approve the launch of ${job.plan}`,
        detail: `${job.launch_approval.decisions.length} of ${job.launch_approval.required} launch approvals recorded.`,
        href,
      })
    } else if (
      job.phase === 'awaiting_launch_approval' &&
      job.requested.operator === view.operator
    ) {
      items.push({
        id: `${job.id}-launch-wait`,
        tone: 'waiting',
        title: `Launch of ${job.plan} is waiting on other approvers`,
        detail: `${job.launch_approval.decisions.length} of ${job.launch_approval.required} launch approvals recorded.`,
        href,
      })
    }
    if (view.can_launch && job.phase === 'reviewing_commands') {
      const count = job.command_review?.mismatches.length ?? 0
      items.push({
        id: `${job.id}-review`,
        tone: 'action',
        title: `Review venue differences for ${job.plan}`,
        detail: count
          ? `${count} ${count === 1 ? 'difference is' : 'differences are'} open. Ingress stays closed.`
          : 'Venue verification is still pending. Ingress stays closed.',
        href,
      })
    }
    if (view.can_launch && job.phase === 'mismatch') {
      items.push({
        id: `${job.id}-mismatch`,
        tone: 'action',
        title: `Resolve the mismatch on ${job.plan}`,
        detail:
          'Ingress stays closed. Compare the reports, fix the venue, then launch the plan again.',
        href,
      })
    }
    if (
      job.phase === 'awaiting_approval' &&
      job.ingress_approval &&
      view.can_approve &&
      canApprove(job.ingress_approval, job.requested.operator, view.operator)
    ) {
      items.push({
        id: `${job.id}-ingress`,
        tone: 'action',
        title: `Approve reopening ${job.plan}`,
        detail: `${job.ingress_approval.decisions.length} of ${job.ingress_approval.required} ingress approvals recorded.`,
        href,
      })
    } else if (
      job.phase === 'awaiting_approval' &&
      job.requested.operator === view.operator &&
      job.ingress_approval
    ) {
      items.push({
        id: `${job.id}-ingress-wait`,
        tone: 'waiting',
        title: `Reopening ${job.plan} is waiting on other approvers`,
        detail: `${job.ingress_approval.decisions.length} of ${job.ingress_approval.required} ingress approvals recorded.`,
        href,
      })
    }
  }
  return items
}
