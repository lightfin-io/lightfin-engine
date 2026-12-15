import { canApprove } from '../../components/ApprovalStatus'
import type { Approvals } from '../../components/ApprovalStatus'
import type { AttentionItem } from '../shell/attention'

export type MarketStatus = 'active' | 'paused' | 'retired'
export type Definition = {
  market_id: number
  symbol: string
  tick_size: string
  lot_size: string
  min_order_size: string
  max_order_quantity: string
  min_price: string
  max_price: string
  max_orders: number
  max_price_levels: number
}
export type Market = Definition & { status: MarketStatus }
export type Action =
  | { action: 'list'; definition: Definition }
  | { action: 'pause' | 'resume' | 'retire'; market_id: number }
export type Receipt = {
  submission: {
    request_id: string
    operator: string
    submitted_at_ms: number
    gateway_sequence: string
    action: Action
    approval: Approvals
  }
  committed:
    | null
    | ({ wal_sequence: string } & (
        | { outcome: 'applied'; status: MarketStatus }
        | { outcome: 'rejected'; reason: string }
      ))
}
export type MarketView = {
  catalog: null | { wal_sequence: string; markets: Market[] }
  catalog_configured: boolean
  catalog_stale: boolean
  can_manage: boolean
  operator: string | null
  recent_actions: Receipt[]
  pending_problem: string | null
}
export type Submission = { id: string; action: Action }

export const operations = {
  list: 'List',
  pause: 'Pause',
  resume: 'Resume',
  retire: 'Retire',
}
export const rejections: Record<string, string> = {
  DuplicateMarket: 'Market ID or symbol already reserved',
  InvalidMarketDefinition: 'Invalid market definition',
  InvalidMarketTransition: 'Market status no longer permits this action',
  MarketHasOpenOrders: 'Cancel all resting orders before retiring',
  UnknownMarket: 'Market ID is unknown',
}

export const fields = [
  { label: 'Market ID', name: 'market_id', kind: 'integer', max: 65_535 },
  { label: 'Symbol', name: 'symbol', kind: 'text', max: 24 },
  { label: 'Tick size', name: 'tick_size', kind: 'decimal' },
  { label: 'Lot size', name: 'lot_size', kind: 'decimal' },
  { label: 'Minimum order size', name: 'min_order_size', kind: 'decimal' },
  {
    label: 'Maximum order quantity',
    name: 'max_order_quantity',
    kind: 'decimal',
    initial: '0',
  },
  { label: 'Minimum price', name: 'min_price', kind: 'decimal', initial: '0' },
  { label: 'Maximum price', name: 'max_price', kind: 'decimal', initial: '0' },
  { label: 'Order slots', name: 'max_orders', kind: 'integer', max: 1_000_000 },
  {
    label: 'Price levels',
    name: 'max_price_levels',
    kind: 'integer',
    max: 100_000,
  },
] as const

export function listing(form: HTMLFormElement): Definition {
  const data = new FormData(form)
  const values = fields.map(field => {
    const value = String(data.get(field.name) ?? '').trim()
    if (field.kind === 'integer') return [field.name, Number(value)]
    if (field.kind === 'text') return [field.name, value]
    if (!/^\d+(\.\d{1,8})?$/.test(value))
      throw new Error(
        `${field.label} needs a decimal with up to eight fractional digits.`,
      )
    const [whole, fraction = ''] = value.split('.')
    const units = BigInt(whole + fraction.padEnd(8, '0'))
    if (units > (1n << 64n) - 1n)
      throw new Error(`${field.label} exceeds the supported range.`)
    return [field.name, units.toString()]
  })
  return {
    ...Object.fromEntries(values),
  } as Definition
}

export function decimal(units: string) {
  const digits = units.padStart(9, '0')
  const fraction = digits.slice(-8).replace(/0+$/, '')
  return fraction ? `${digits.slice(0, -8)}.${fraction}` : digits.slice(0, -8)
}

export function marketAttention(view: MarketView): AttentionItem[] {
  if (!view.can_manage) return []
  const items: AttentionItem[] = []
  for (const { submission, committed } of view.recent_actions) {
    if (committed) continue
    const action = submission.action
    const market =
      action.action === 'list' ? action.definition.market_id : action.market_id
    const name = `${operations[action.action]} #${market}`
    const href = `/markets#market-action-${submission.request_id}`
    const approval = submission.approval
    const awaiting = approval.decisions.length < approval.required
    if (canApprove(approval, submission.operator, view.operator)) {
      items.push({
        id: submission.request_id,
        tone: 'action',
        title: `Approve ${name}`,
        detail: `Requested by ${submission.operator}. ${approval.decisions.length} of ${approval.required} approvals recorded.`,
        href,
      })
    } else if (submission.operator === view.operator) {
      items.push({
        id: submission.request_id,
        tone: 'waiting',
        title: `${name} is still open`,
        detail: awaiting
          ? `${approval.decisions.length} of ${approval.required} approvals recorded.`
          : 'Waiting for the cluster to commit.',
        href,
      })
    }
  }
  return items
}
