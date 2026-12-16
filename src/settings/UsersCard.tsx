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
import { callAction, useAction } from '@/lib/useAction'
import { addUser, resetUserPassword, setUserRole } from './actions'
import type { UserSummary } from './queries'

const ROLES: { value: Role; label: string }[] = [
  { value: 'creator', label: 'Creator' },
  { value: 'admin', label: 'Admin' },
]

/** A new person: name, email, role and a first password, which the admin hands them. */
function AddUserForm({ onClose }: { onClose: () => void }) {
  const [name, setName] = useState('')
  const [email, setEmail] = useState('')
  const [role, setRole] = useState<Role>('creator')
  const [password, setPassword] = useState('')
  const add = useAction(addUser, { onDone: onClose })

  function submit(e: FormEvent) {
    e.preventDefault()
    void add.run({ name, email, role, password })
  }

  return (
    <form method="post" onSubmit={submit}>
      <DialogBody>
        <TextField label="Name" name="name" value={name} onChange={setName} required autoFocus autoComplete="off" error={add.fields.name} />
        <TextField label="Email" type="email" name="email" value={email} onChange={setEmail} required autoComplete="off" error={add.fields.email} />
        <Select label="Role" name="role" value={role} options={ROLES} onChange={(next) => setRole(next ?? 'creator')} required error={add.fields.role} />
        <TextField label="Password" type="password" name="password" value={password} onChange={setPassword} required autoComplete="new-password" error={add.fields.password} />
        <Text size="sm" tone="muted">
          At least 10 characters. Give it to them; they can change it on their account page.
        </Text>
        {add.message && <Notice tone="danger">{add.message}</Notice>}
      </DialogBody>
      <DialogActions>
        <Button onClick={onClose}>Cancel</Button>
        <Button variant="primary" type="submit" busy={add.busy}>
          Add
        </Button>
      </DialogActions>
    </form>
  )
}

/** A new password for someone else. Your own is changed on /account. */
function ResetForm({ user, onClose }: { user: UserSummary; onClose: (done: boolean) => void }) {
  const [password, setPassword] = useState('')
  const reset = useAction(resetUserPassword, { onDone: () => onClose(true) })

  function submit(e: FormEvent) {
    e.preventDefault()
    void reset.run({ id: user.id, password })
  }

  return (
    <form method="post" onSubmit={submit}>
      <DialogBody>
        <TextField label="New password" type="password" name="password" value={password} onChange={setPassword} required autoFocus autoComplete="new-password" error={reset.fields.password} />
        <Text size="sm" tone="muted">
          At least 10 characters. Give it to them; they can change it on their account page.
        </Text>
        {reset.message && <Notice tone="danger">{reset.message}</Notice>}
      </DialogBody>
      <DialogActions>
        <Button onClick={() => onClose(false)}>Cancel</Button>
        <Button variant="primary" type="submit" busy={reset.busy}>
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

  // callAction, not useAction: two people's roles can be changed in quick succession
  async function changeRole(user: UserSummary, role: Role) {
    const result = await callAction(setUserRole, { id: user.id, role })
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
