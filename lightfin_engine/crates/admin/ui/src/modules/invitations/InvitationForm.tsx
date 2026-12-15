import { Button } from '../../components/Button'
import { TextInput } from '../../components/TextInput'
import { useInvitations } from './useInvitations'

export function InvitationForm() {
  const {
    target,
    setTarget,
    grant,
    setGrant,
    disabled,
    request,
    offline,
    message,
  } = useInvitations()
  return (
    <>
      <form className="grid max-w-xl gap-4" onSubmit={request}>
        <label className="grid gap-1 text-sm text-muted">
          New account ID
          <TextInput
            value={target}
            onChange={event => setTarget(event.target.value)}
            disabled={disabled}
            required
            maxLength={256}
            autoComplete="off"
            spellCheck={false}
          />
        </label>
        <label className="flex items-start gap-2 text-sm">
          <input
            className="mt-1"
            type="checkbox"
            checked={grant}
            onChange={event => setGrant(event.target.checked)}
            disabled={disabled}
          />
          <span>
            Can manage invitations
            <span className="block text-muted">
              After enrollment they can request, approve, and issue invitations.
            </span>
          </span>
        </label>
        <Button
          type="submit"
          className="justify-self-start"
          disabled={disabled}
        >
          Request invitation
        </Button>
      </form>
      {offline && (
        <p role="status" className="text-warning">
          Invitation status is disconnected.
        </p>
      )}
      {message && (
        <p role="alert" className="text-warning">
          {message}
        </p>
      )}
    </>
  )
}
