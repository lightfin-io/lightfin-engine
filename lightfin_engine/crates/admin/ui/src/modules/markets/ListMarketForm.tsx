import { Button } from '../../components/Button'
import { fields } from './model'
import { useMarkets } from './useMarkets'

export function ListMarketForm() {
  const { view, disabled, list, message, submission, sending, submit } =
    useMarkets()
  if (!view?.can_manage) return null
  return (
    <>
      <details className="rounded-md border border-line bg-panel p-4">
        <summary className="cursor-pointer font-semibold">
          List a market
        </summary>
        <p className="my-3 text-sm text-muted">
          Enter human decimals with up to eight fractional digits. Zero leaves a
          risk limit unbounded. If listing requires approval, other market
          operators must approve before it commits.
        </p>
        <form
          className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4"
          onSubmit={list}
        >
          {fields.map(field => (
            <label key={field.name} className="grid gap-1 text-sm text-muted">
              {field.label}
              <input
                required
                type={field.kind === 'integer' ? 'number' : 'text'}
                inputMode={field.kind === 'decimal' ? 'decimal' : undefined}
                name={field.name}
                min={field.kind === 'integer' ? 0 : undefined}
                max={
                  field.kind === 'integer'
                    ? 'max' in field
                      ? field.max
                      : 4_294_967_295
                    : undefined
                }
                maxLength={field.kind === 'text' ? field.max : undefined}
                defaultValue={'initial' in field ? field.initial : undefined}
                className="w-full rounded-md border border-line bg-canvas px-2.5 py-1.5 text-ink"
              />
            </label>
          ))}
          <Button type="submit" className="self-end" disabled={disabled}>
            List market
          </Button>
        </form>
      </details>
      {message && (
        <p role="alert" className="text-sm text-warning">
          {message}
        </p>
      )}
      {submission && !sending && (
        <Button onClick={() => void submit(submission)}>
          Retry submission
        </Button>
      )}
      {view.pending_problem && (
        <p role="status" className="text-sm text-warning">
          {view.pending_problem}
        </p>
      )}
    </>
  )
}
