import { type Definition, decimal, fields } from './model'

export function MarketParameters({ definition }: { definition: Definition }) {
  return (
    <details>
      <summary className="cursor-pointer text-sm text-muted">
        View parameters
      </summary>
      <dl className="mt-2 grid gap-1 text-sm">
        {fields.slice(2).map(field => (
          <div key={field.name} className="flex justify-between gap-3">
            <dt className="text-muted">{field.label}</dt>
            <dd>
              {field.kind === 'decimal'
                ? decimal(definition[field.name])
                : definition[field.name]}
            </dd>
          </div>
        ))}
      </dl>
    </details>
  )
}
