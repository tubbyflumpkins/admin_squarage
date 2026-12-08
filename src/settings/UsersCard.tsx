'use client'

import { useState, type FormEvent } from 'react'
import type { Role } from '@/auth/roles'
import Button from '@/kit/Button'
import Card from '@/kit/Card'
import Dialog, { DialogActions, DialogBody } from '@/kit/Dialog'
import List from '@/kit/List'
import Menu from '@/kit/Menu'
import Notice from '@/kit/Notice'
import PersonChip from '@/kit/PersonChip'
import Pill from '@/kit/Pill'
import Select from '@/kit/Select'
import Text from '@/kit/Text'
import TextField from '@/kit/TextField'
import { useToast } from '@/kit/Toast'
import { addUser, resetUserPassword, setUserRole } from './actions'
import type { UserSummary } from './queries'

type Failure = { message: string; fields?: Record<string, string> }
type Result = { ok: true } | ({ ok: false } & Failure)
const UNREACHABLE = 'That did not save. Try again.'
const ROLES: { value: Role; label: string }[] = [
  { value: 'creator', label: 'Creator' },
  { value: 'admin', label: 'Admin' },
]

/** Runs an action; a request that never came back is the usual failure. */
async function attempt(action: () => Promise<Result>): Promise<Result> {
  try {
    return await action()
  } catch {
    return { ok: false, message: UNREACHABLE }
  }
}

/** A new person: name, email, role and a first password, which the admin hands them. */
function AddUserForm({ onClose }: { onClose: () => void }) {
  const [name, setName] = useState('')
  const [email, setEmail] = useState('')
  const [role, setRole] = useState<Role>('creator')
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<Failure | null>(null)

  async function add(e: FormEvent) {
    e.preventDefault()
    setBusy(true)
    setFailure(null)
    const result = await attempt(() => addUser({ name, email, role, password }))
    setBusy(false)
    if (result.ok) onClose()
    else setFailure(result)
  }

  return (
    <form method="post" onSubmit={add}>
      <DialogBody>
        <TextField label="Name" name="name" value={name} onChange={setName} required autoFocus autoComplete="off" error={failure?.fields?.name} />
        <TextField label="Email" type="email" name="email" value={email} onChange={setEmail} required autoComplete="off" error={failure?.fields?.email} />
        <Select label="Role" name="role" value={role} options={ROLES} onChange={(next) => setRole(next ?? 'creator')} required error={failure?.fields?.role} />
        <TextField label="Password" type="password" name="password" value={password} onChange={setPassword} required autoComplete="new-password" error={failure?.fields?.password} />
        <Text size="sm" tone="muted">
          At least 10 characters. Give it to them; they can change it on their account page.
        </Text>
        {failure && <Notice tone="danger">{failure.message}</Notice>}
      </DialogBody>
      <DialogActions>
        <Button onClick={onClose}>Cancel</Button>
        <Button variant="primary" type="submit" busy={busy}>
          Add
        </Button>
      </DialogActions>
    </form>
  )
}

/** A new password for someone else. Your own is changed on /account. */
function ResetForm({ user, onClose }: { user: UserSummary; onClose: (done: boolean) => void }) {
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<Failure | null>(null)

  async function save(e: FormEvent) {
    e.preventDefault()
    setBusy(true)
    setFailure(null)
    const result = await attempt(() => resetUserPassword({ id: user.id, password }))
    setBusy(false)
    if (result.ok) onClose(true)
    else setFailure(result)
  }

  return (
    <form method="post" onSubmit={save}>
      <DialogBody>
        <TextField label="New password" type="password" name="password" value={password} onChange={setPassword} required autoFocus autoComplete="new-password" error={failure?.fields?.password} />
        <Text size="sm" tone="muted">
          At least 10 characters. Give it to them; they can change it on their account page.
        </Text>
        {failure && <Notice tone="danger">{failure.message}</Notice>}
      </DialogBody>
      <DialogActions>
        <Button onClick={() => onClose(false)}>Cancel</Button>
        <Button variant="primary" type="submit" busy={busy}>
          Save
        </Button>
      </DialogActions>
    </form>
  )
}

/**
 * Everyone who can sign in: name, email, role, and a row menu to make them an admin or a creator, or set a new
 * password. Your own row offers only Change password, which goes to /account. There is no delete.
 */
export default function UsersCard({ users, me }: { users: UserSummary[]; me: string }) {
  const toast = useToast()
  const [adding, setAdding] = useState(false)
  const [resetting, setResetting] = useState<UserSummary | null>(null)

  async function changeRole(user: UserSummary, role: Role) {
    const result = await attempt(() => setUserRole({ id: user.id, role }))
    toast.show(result.ok ? `${user.name} is ${role === 'admin' ? 'an admin' : 'a creator'} now.` : result.message, result.ok ? 'ok' : 'danger')
  }

  function itemsFor(user: UserSummary) {
    if (user.id === me) return [{ label: 'Change password', href: '/account' }]
    return [
      user.role === 'admin'
        ? { label: 'Make creator', onSelect: () => void changeRole(user, 'creator') }
        : { label: 'Make admin', onSelect: () => void changeRole(user, 'admin') },
      { label: 'Reset password', onSelect: () => setResetting(user) },
    ]
  }

  return (
    <Card
      title="Users"
      action={
        <Button size="sm" onClick={() => setAdding(true)}>
          Add user
        </Button>
      }
    >
      <List
        columns={[
          { key: 'name', render: (user) => <PersonChip name={user.name || user.email} /> },
          {
            key: 'email',
            render: (user) => (
              <Text as="span" size="sm" tone="muted">
                {user.email}
              </Text>
            ),
          },
          { key: 'role', render: (user) => <Pill tone={user.role === 'admin' ? 'green' : 'neutral'}>{user.role === 'admin' ? 'Admin' : 'Creator'}</Pill> },
        ]}
        rows={users}
        rowKey={(user) => user.id}
        trailing={(user) => <Menu label={`More actions for ${user.name || user.email}`} items={itemsFor(user)} />}
        empty={{ title: 'Nobody yet' }}
      />
      <Dialog open={adding} onClose={() => setAdding(false)} title="Add user">
        {adding && <AddUserForm onClose={() => setAdding(false)} />}
      </Dialog>
      <Dialog open={resetting !== null} onClose={() => setResetting(null)} title={resetting ? `Reset password for ${resetting.name}` : undefined}>
        {resetting && (
          <ResetForm
            key={resetting.id}
            user={resetting}
            onClose={(done) => {
              if (done) toast.show(`New password set for ${resetting.name}.`)
              setResetting(null)
            }}
          />
        )}
      </Dialog>
    </Card>
  )
}
