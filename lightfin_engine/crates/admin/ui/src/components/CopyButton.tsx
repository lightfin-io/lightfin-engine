import { useState } from 'react'

export function CopyButton({ text, label }: { text: string; label: string }) {
  const [note, setNote] = useState('')
  return (
    <button
      type="button"
      className="rounded-md border border-line bg-panel-heading px-3 py-1.5 text-sm font-medium hover:border-muted"
      onClick={() => {
        void navigator.clipboard.writeText(text).then(
          () => {
            setNote('Copied')
            window.setTimeout(() => setNote(''), 2_000)
          },
          () => setNote('Select and copy manually'),
        )
      }}
    >
      {note || label}
    </button>
  )
}
