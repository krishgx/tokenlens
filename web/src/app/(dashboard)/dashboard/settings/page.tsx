'use client'

import { useEffect, useState } from 'react'
import { useRouter } from 'next/navigation'
import { useQueryState, parseAsStringLiteral } from 'nuqs'
import { IconCheck, IconCopy, IconPlus } from '@tabler/icons-react'
import { trpc } from '../../../../trpc/client.ts'
import { Drawer, Modal } from '../../../../components/ui/Overlay.tsx'
import { Segmented } from '../../../../components/ui/Segmented.tsx'
import { Empty, Section, SectionError, Skel } from '../../../../components/ledger/primitives.tsx'
import { int, utcDate, utcIso } from '../../../../components/ledger/format.ts'
import { gatewayBaseUrl } from '../../../../lib/gatewayUrl.ts'
import { trpcErrorMessage } from '../../../../lib/trpcErrorMessage.ts'
import { LedgerFormRow, LedgerNotice, LedgerRow, RowNote } from './LedgerRow.tsx'

const GATEWAY_URL = gatewayBaseUrl()
const TAB_IDS = ['general', 'team', 'gateway'] as const
type Tab = (typeof TAB_IDS)[number]

const TAB_OPTIONS: ReadonlyArray<{ label: string; value: Tab }> = [
  { label: 'General', value: 'general' },
  { label: 'Team', value: 'team' },
  { label: 'Gateway', value: 'gateway' },
]

const MEMBER_COLS = 'minmax(0, 1.3fr) minmax(0, 1.5fr) 128px 120px 84px'
const INVITE_COLS = 'minmax(0, 2fr) 128px 120px 196px'

// Pragmatic client check so a typo gets an inline message instead of the
// browser tooltip; the server still validates with Zod.
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

type InviteResult = { email: string; role: 'member' | 'viewer'; inviteUrl: string; emailSent: boolean }

// Destructive confirm buttons inside the remove and revoke dialogs.
const DANGER_BTN: React.CSSProperties = { background: 'var(--err)', borderColor: 'var(--err)', color: 'var(--bg)' }
// Quiet text-weight buttons for row actions.
const ROW_BTN: React.CSSProperties = { height: 30, padding: '0 10px', border: 0, background: 'transparent', color: 'var(--t2)' }

function expiresIn(date: Date | string): string {
  const hours = Math.round((new Date(date).getTime() - Date.now()) / 3_600_000)
  if (hours <= 0) return 'Expired'
  if (hours < 48) return `${hours}h`
  return `${Math.round(hours / 24)}d`
}

function initials(name: string | null | undefined, email: string): string {
  if (name) return name.split(' ').map((w) => w[0]).join('').toUpperCase().slice(0, 2)
  return email.slice(0, 2).toUpperCase()
}

function SavedNote({ show }: { show: boolean }) {
  if (!show) return null
  return (
    <RowNote tone="muted">
      <IconCheck size={13} stroke={2.2} color="var(--accent)" aria-hidden />
      Saved
    </RowNote>
  )
}

function joined(date: Date | string): string {
  return utcDate(date)
}

function RowSkeletons({ n, height = 52 }: { n: number; height?: number }) {
  return (
    <>
      {Array.from({ length: n }, (_, i) => (
        <div key={i} className="lg-row" style={{ height, display: 'flex', alignItems: 'center' }}>
          <Skel h={12} />
        </div>
      ))}
    </>
  )
}

/** Copies an invite link and confirms it in place for two seconds. */
function CopyLinkButton({
  url,
  style,
  title,
}: {
  url: string
  style?: React.CSSProperties | undefined
  title?: string | undefined
}) {
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle')

  useEffect(() => {
    if (state === 'idle') return
    const t = setTimeout(() => setState('idle'), 2000)
    return () => clearTimeout(t)
  }, [state])

  return (
    <button
      type="button"
      className="lg-btn"
      style={style}
      title={title}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(url)
          setState('copied')
        } catch {
          setState('failed')
        }
      }}
    >
      {state === 'copied' ? (
        <IconCheck size={14} stroke={2} color="var(--accent)" aria-hidden />
      ) : (
        <IconCopy size={14} stroke={1.8} aria-hidden />
      )}
      <span aria-live="polite">{state === 'copied' ? 'Copied' : state === 'failed' ? 'Copy failed' : 'Copy link'}</span>
    </button>
  )
}

export default function SettingsPage() {
  const [tab, setTab] = useQueryState('tab', parseAsStringLiteral(TAB_IDS).withDefault('general'))

  const utils = trpc.useUtils()
  const router = useRouter()
  const settingsQuery = trpc.workspace.getSettings.useQuery()
  const membersQuery = trpc.workspace.listMembers.useQuery()
  const invitesQuery = trpc.invite.listPendingInvites.useQuery()
  const settings = settingsQuery.data
  const members = membersQuery.data ?? []
  const pendingInvites = invitesQuery.data ?? []

  const [name, setName] = useState('')
  const [budgetCap, setBudgetCap] = useState('')
  const [nameError, setNameError] = useState<string | null>(null)
  const [capError, setCapError] = useState<string | null>(null)

  const [inviteOpen, setInviteOpen] = useState(false)
  const [inviteEmail, setInviteEmail] = useState('')
  const [inviteRole, setInviteRole] = useState<'member' | 'viewer'>('member')
  const [inviteEmailError, setInviteEmailError] = useState<string | null>(null)
  const [inviteResult, setInviteResult] = useState<InviteResult | null>(null)
  const [removeTarget, setRemoveTarget] = useState<string | null>(null)
  const [revokeTarget, setRevokeTarget] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)

  useEffect(() => {
    if (!settings) return
    setName(settings.name)
    setBudgetCap(settings.budgetCap !== null ? String(settings.budgetCap) : '')
  }, [settings])

  const updateName = trpc.workspace.updateName.useMutation({
    onSuccess: () => {
      void utils.workspace.getSettings.invalidate()
      // The sidebar reads the workspace name in the server layout; re-render it.
      router.refresh()
    },
    onError: (e) => setNameError(trpcErrorMessage(e, 'Name not saved. Try again.')),
  })
  const updateCap = trpc.workspace.updateBudgetCap.useMutation({
    onSuccess: () => {
      void utils.workspace.getSettings.invalidate()
      void utils.budget.getWorkspaceBudgetStatus.invalidate()
    },
    onError: (e) => setCapError(trpcErrorMessage(e, 'Cap not saved. Try again.')),
  })
  const updateRole = trpc.workspace.updateMemberRole.useMutation({
    onSuccess: () => void utils.workspace.listMembers.invalidate(),
  })
  const removeMember = trpc.workspace.removeMember.useMutation({
    onSuccess: () => {
      setRemoveTarget(null)
      void utils.workspace.listMembers.invalidate()
      void utils.workspace.getSettings.invalidate()
    },
  })
  const sendInvite = trpc.invite.sendInvite.useMutation({
    onSuccess: (data, vars) => {
      setInviteResult({ email: data.email, role: vars.role ?? 'member', inviteUrl: data.inviteUrl, emailSent: data.emailSent })
      void utils.invite.listPendingInvites.invalidate()
    },
  })
  const revokeInvite = trpc.invite.revokeInvite.useMutation({
    onSuccess: (_data, vars) => {
      setRevokeTarget(null)
      utils.invite.listPendingInvites.setData(undefined, (prev) => prev?.filter((i) => i.id !== vars.id))
      void utils.invite.listPendingInvites.invalidate()
    },
  })

  function resetInviteForm() {
    setInviteEmail('')
    setInviteRole('member')
    setInviteEmailError(null)
    setInviteResult(null)
    sendInvite.reset()
  }

  function closeInvite() {
    setInviteOpen(false)
    resetInviteForm()
  }

  function submitInvite() {
    const email = inviteEmail.trim()
    if (!EMAIL_RE.test(email)) {
      setInviteEmailError('Enter a valid email address, like name@company.com.')
      return
    }
    setInviteEmailError(null)
    sendInvite.mutate({ email, role: inviteRole })
  }

  function saveCap() {
    setCapError(null)
    const parsed = budgetCap === '' ? null : parseFloat(budgetCap)
    if (parsed !== null && (isNaN(parsed) || parsed <= 0)) {
      setCapError('Enter an amount above zero, or leave it empty for no cap.')
      return
    }
    updateCap.mutate({ budgetCap: parsed })
  }

  const removing = members.find((m) => m.userId === removeTarget)
  const revoking = pendingInvites.find((i) => i.id === revokeTarget)

  return (
    <div className="lg" style={{ maxWidth: 1080 }}>
      <header className="lg-head">
        <div>
          <h1>Settings</h1>
          <div className="lg-head-sub">
            {settings ? <span>{settings.name}</span> : <Skel w={140} h={14} />}
          </div>
        </div>
        <div className="lg-head-actions">
          <Segmented
            options={TAB_OPTIONS}
            value={tab}
            onChange={(v) => void setTab(v === 'general' ? null : v)}
            label="Settings sections"
          />
          {tab === 'team' && (
            <button type="button" className="lg-btn" data-variant="primary" onClick={() => setInviteOpen(true)}>
              <IconPlus size={14} stroke={2} aria-hidden />
              Invite
            </button>
          )}
        </div>
      </header>

      {tab === 'general' && (
        <Section title="Workspace">
          {settingsQuery.isError ? (
            <SectionError
              detail="The workspace settings could not be loaded."
              onRetry={() => void settingsQuery.refetch()}
            />
          ) : settingsQuery.isLoading || !settings ? (
            <RowSkeletons n={4} height={72} />
          ) : (
            <>
              <LedgerRow label="Plan" hint="Change your plan on the Billing page.">
                <dl className="lg-dl" style={{ marginTop: -9 }}>
                  <dt style={{ borderTop: 0 }}>Plan</dt>
                  <dd style={{ borderTop: 0, textTransform: 'capitalize', fontWeight: 500 }}>{settings.plan ?? 'free'}</dd>
                  <dt>Members</dt>
                  <dd className="lg-num">{int(settings.memberCount)}</dd>
                  <dt>Created</dt>
                  <dd className="lg-num">{settings.createdAt ? utcIso(new Date(settings.createdAt)) : 'Unknown'}</dd>
                  <dt>Workspace ID</dt>
                  <dd className="lg-id lg-ellip" title={settings.id}>
                    {settings.id}
                  </dd>
                </dl>
              </LedgerRow>

              <LedgerFormRow
                label="Workspace name"
                hint="Shown in the sidebar and in invite emails."
                htmlFor="ws-name"
                onSubmit={(e) => {
                  e.preventDefault()
                  setNameError(null)
                  updateName.mutate({ name })
                }}
              >
                <div className="tl-inline">
                  <input
                    id="ws-name"
                    className="tl-input"
                    style={{ height: 36 }}
                    value={name}
                    maxLength={100}
                    onChange={(e) => {
                      setName(e.target.value)
                      setNameError(null)
                      updateName.reset()
                    }}
                  />
                  <button
                    type="submit"
                    className="lg-btn"
                    disabled={!name.trim() || name === settings.name || updateName.isPending}
                  >
                    {updateName.isPending ? 'Saving…' : 'Save'}
                  </button>
                </div>
                {nameError && <RowNote tone="err">{nameError}</RowNote>}
                <SavedNote show={updateName.isSuccess} />
              </LedgerFormRow>

              <LedgerFormRow
                label="Monthly workspace cap"
                hint="Once total spend this month reaches the cap, every request gets HTTP 429. Leave empty for no cap."
                htmlFor="ws-cap"
                onSubmit={(e) => {
                  e.preventDefault()
                  saveCap()
                }}
              >
                <div className="tl-inline">
                  <div className="tl-affix" style={{ flex: 1 }}>
                    <span>$</span>
                    <input
                      id="ws-cap"
                      type="number"
                      min="0"
                      step="0.01"
                      className="tl-input lg-num"
                      style={{ height: 36 }}
                      placeholder="No cap"
                      value={budgetCap}
                      onChange={(e) => {
                        setBudgetCap(e.target.value)
                        setCapError(null)
                        updateCap.reset()
                      }}
                    />
                  </div>
                  <button type="submit" className="lg-btn" disabled={updateCap.isPending}>
                    {updateCap.isPending ? 'Saving…' : 'Save'}
                  </button>
                </div>
                {capError && <RowNote tone="err">{capError}</RowNote>}
                <SavedNote show={updateCap.isSuccess} />
              </LedgerFormRow>
            </>
          )}
        </Section>
      )}

      {tab === 'team' && (
        <>
          <Section title="Members" count={membersQuery.isSuccess ? members.length : undefined}>
            {membersQuery.isError ? (
              <SectionError
                detail="The member list could not be loaded."
                onRetry={() => void membersQuery.refetch()}
              />
            ) : (
              <div className="lg-scroll">
                <div style={{ minWidth: 680 }}>
                  <div
                    className="lg-th"
                    style={{ display: 'grid', gridTemplateColumns: MEMBER_COLS, gap: 16, height: 36, alignItems: 'center' }}
                  >
                    <span>Name</span>
                    <span>Email</span>
                    <span>Role</span>
                    <span>Joined</span>
                    <span aria-hidden />
                  </div>
                  {membersQuery.isLoading && <RowSkeletons n={3} />}
                  {membersQuery.isSuccess && members.length === 0 && (
                    <Empty title="No members yet">Invite a teammate to share this workspace.</Empty>
                  )}
                  {members.map((m) => {
                    const isAdmin = m.role === 'admin'
                    return (
                      <div
                        key={m.userId}
                        className="lg-row"
                        style={{
                          display: 'grid',
                          gridTemplateColumns: MEMBER_COLS,
                          gap: 16,
                          alignItems: 'center',
                          minHeight: 52,
                          fontSize: 13.5,
                        }}
                      >
                        <span style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
                          <span className="dash-avatar" aria-hidden>
                            {initials(m.name, m.email)}
                          </span>
                          <span className="lg-ellip" style={{ fontWeight: 500 }}>
                            {m.name ?? m.email.split('@')[0]}
                          </span>
                        </span>
                        <span className="lg-2 lg-ellip" title={m.email}>
                          {m.email}
                        </span>
                        <span>
                          {isAdmin ? (
                            'Admin'
                          ) : (
                            <select
                              className="tl-select"
                              style={{ width: 112, height: 30 }}
                              value={m.role}
                              disabled={updateRole.isPending}
                              aria-label={`Role for ${m.email}`}
                              onChange={(e) =>
                                updateRole.mutate({
                                  userId: m.userId,
                                  newRole: e.target.value as 'member' | 'viewer',
                                })
                              }
                            >
                              <option value="member">Member</option>
                              <option value="viewer">Viewer</option>
                            </select>
                          )}
                        </span>
                        <span className="lg-num lg-muted">{joined(m.joinedAt)}</span>
                        <span className="lg-r">
                          {!isAdmin && (
                            <button
                              type="button"
                              className="lg-btn"
                              style={ROW_BTN}
                              onClick={() => setRemoveTarget(m.userId)}
                            >
                              Remove
                            </button>
                          )}
                        </span>
                      </div>
                    )
                  })}
                </div>
              </div>
            )}
            {updateRole.isError && (
              <div style={{ paddingTop: 10 }}>
                <RowNote tone="err">Role not changed. {trpcErrorMessage(updateRole.error, 'Try again.')}</RowNote>
              </div>
            )}
          </Section>

          <Section title="Pending invites" count={invitesQuery.isSuccess ? pendingInvites.length : undefined}>
            {invitesQuery.error?.data?.code === 'FORBIDDEN' ? (
              <Empty title="Only admins can see pending invites" />
            ) : invitesQuery.isError ? (
              <SectionError
                detail="Pending invites could not be loaded."
                onRetry={() => void invitesQuery.refetch()}
              />
            ) : (
              <div className="lg-scroll">
                <div style={{ minWidth: 620 }}>
                  <div
                    className="lg-th"
                    style={{ display: 'grid', gridTemplateColumns: INVITE_COLS, gap: 16, height: 36, alignItems: 'center' }}
                  >
                    <span>Email</span>
                    <span>Role</span>
                    <span>Expires in</span>
                    <span aria-hidden />
                  </div>
                  {invitesQuery.isLoading && <RowSkeletons n={2} height={48} />}
                  {invitesQuery.isSuccess && pendingInvites.length === 0 && (
                    <Empty title="No pending invites">
                      Invites you send appear here until they are accepted or expire.
                    </Empty>
                  )}
                  {pendingInvites.map((inv) => (
                    <div
                      key={inv.id}
                      className="lg-row"
                      style={{
                        display: 'grid',
                        gridTemplateColumns: INVITE_COLS,
                        gap: 16,
                        alignItems: 'center',
                        minHeight: 48,
                        fontSize: 13.5,
                      }}
                    >
                      <span className="lg-ellip" style={{ fontWeight: 500 }} title={inv.email}>
                        {inv.email}
                      </span>
                      <span className="lg-2" style={{ textTransform: 'capitalize' }}>
                        {inv.role}
                      </span>
                      <span className="lg-num lg-muted">{inv.expires_at ? expiresIn(inv.expires_at) : 'No expiry'}</span>
                      <span className="lg-r" style={{ display: 'flex', justifyContent: 'flex-end', gap: 4 }}>
                        <CopyLinkButton url={inv.inviteUrl} style={ROW_BTN} title={`Copy invite link for ${inv.email}`} />
                        <button type="button" className="lg-btn" style={ROW_BTN} onClick={() => setRevokeTarget(inv.id)}>
                          Revoke
                        </button>
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </Section>
        </>
      )}

      {tab === 'gateway' && (
        <Section title="Gateway">
          <LedgerRow label="Base URL" hint="OpenAI-compatible. Point your SDK here instead of the provider.">
            <div className="tl-inline" style={{ alignItems: 'center' }}>
              <code
                className="lg-id lg-ellip"
                style={{
                  flex: 1,
                  minWidth: 0,
                  height: 36,
                  display: 'flex',
                  alignItems: 'center',
                  padding: '0 12px',
                  background: 'var(--surface)',
                  border: '1px solid var(--border)',
                  borderRadius: 8,
                  color: 'var(--t1)',
                }}
              >
                {GATEWAY_URL}
              </code>
              <button
                type="button"
                className="lg-btn"
                onClick={async () => {
                  await navigator.clipboard.writeText(GATEWAY_URL)
                  setCopied(true)
                  setTimeout(() => setCopied(false), 2000)
                }}
              >
                {copied ? <IconCheck size={14} stroke={2} aria-hidden /> : <IconCopy size={14} stroke={1.8} aria-hidden />}
                {copied ? 'Copied' : 'Copy'}
              </button>
            </div>
          </LedgerRow>
          <LedgerRow
            label="Request headers"
            hint={
              <>
                Only <span className="lg-id">Authorization</span> is required. The tags show up as filters on Requests
                and Customers.
              </>
            }
          >
            <dl className="lg-dl" style={{ gridTemplateColumns: 'auto minmax(0, 1fr)', columnGap: 24, marginTop: -9 }}>
              <dt className="lg-id" style={{ borderTop: 0, color: 'var(--t1)' }}>
                Authorization
              </dt>
              <dd className="lg-id" style={{ borderTop: 0 }}>
                Bearer &lt;virtual key&gt;
              </dd>
              <dt className="lg-id" style={{ color: 'var(--t1)' }}>
                X-TL-User-Id
              </dt>
              <dd className="lg-2">Your end customer’s ID</dd>
              <dt className="lg-id" style={{ color: 'var(--t1)' }}>
                X-TL-Feature
              </dt>
              <dd className="lg-2">Product feature, for example chat</dd>
              <dt className="lg-id" style={{ color: 'var(--t1)' }}>
                X-TL-Env
              </dt>
              <dd className="lg-2">production, staging, and so on</dd>
            </dl>
          </LedgerRow>
        </Section>
      )}

      <Drawer open={inviteOpen} title="Invite to workspace" onClose={closeInvite}>
        {inviteResult ? (
          <div className="tl-overlay-body">
            <LedgerNotice tone="ok">
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                <IconCheck size={14} stroke={2.2} color="var(--accent)" aria-hidden />
                <span>
                  {inviteResult.emailSent ? 'Invite emailed to ' : 'Invite created for '}
                  <strong style={{ fontWeight: 600 }}>{inviteResult.email}</strong>.
                </span>
              </span>
            </LedgerNotice>
            <div className="tl-field">
              <label className="tl-label" htmlFor="inv-link">
                Invite link
              </label>
              <div className="tl-inline" style={{ alignItems: 'center' }}>
                <input
                  id="inv-link"
                  readOnly
                  className="tl-input lg-id"
                  style={{ height: 36, flex: 1, minWidth: 0 }}
                  value={inviteResult.inviteUrl}
                  onFocus={(e) => e.currentTarget.select()}
                  aria-describedby="inv-link-hint"
                />
                <CopyLinkButton url={inviteResult.inviteUrl} />
              </div>
              <span id="inv-link-hint" className="tl-hint">
                {inviteResult.emailSent
                  ? 'They can also join with this link. '
                  : 'Email delivery is not set up, share this link instead. '}
                It adds them as {inviteResult.role === 'viewer' ? 'a viewer' : 'a member'} and expires in 48 hours.
              </span>
            </div>
            <div className="tl-overlay-foot">
              <button type="button" className="lg-btn" onClick={resetInviteForm}>
                Invite another
              </button>
              <button type="button" className="lg-btn" data-variant="primary" onClick={closeInvite}>
                Done
              </button>
            </div>
          </div>
        ) : (
        <form
          className="tl-overlay-body"
          noValidate
          onSubmit={(e) => {
            e.preventDefault()
            submitInvite()
          }}
        >
          {sendInvite.error && <LedgerNotice tone="err">{trpcErrorMessage(sendInvite.error, 'Invite not sent. Try again.')}</LedgerNotice>}
          <div className="tl-field">
            <label className="tl-label" htmlFor="inv-email">
              Email
            </label>
            <input
              id="inv-email"
              type="email"
              required
              autoComplete="off"
              className="tl-input"
              style={{ height: 36 }}
              placeholder="colleague@company.com"
              value={inviteEmail}
              aria-invalid={inviteEmailError ? true : undefined}
              aria-describedby={inviteEmailError ? 'inv-email-error' : undefined}
              onChange={(e) => {
                setInviteEmail(e.target.value)
                setInviteEmailError(null)
              }}
            />
            {inviteEmailError && (
              <span id="inv-email-error">
                <RowNote tone="err">{inviteEmailError}</RowNote>
              </span>
            )}
          </div>
          <div className="tl-field">
            <label className="tl-label" htmlFor="inv-role">
              Role
            </label>
            <select
              id="inv-role"
              className="tl-select"
              style={{ height: 36 }}
              value={inviteRole}
              onChange={(e) => setInviteRole(e.target.value as 'member' | 'viewer')}
            >
              <option value="member">Member</option>
              <option value="viewer">Viewer</option>
            </select>
          </div>
          <div className="tl-overlay-foot">
            <button type="button" className="lg-btn" onClick={closeInvite}>
              Cancel
            </button>
            <button
              type="submit"
              className="lg-btn"
              data-variant="primary"
              disabled={!inviteEmail.trim() || sendInvite.isPending}
            >
              {sendInvite.isPending ? 'Sending…' : 'Send invite'}
            </button>
          </div>
        </form>
        )}
      </Drawer>

      <Modal
        open={!!removeTarget}
        title={`Remove ${removing?.name ?? removing?.email ?? 'member'}?`}
        onClose={() => setRemoveTarget(null)}
      >
        <p>They lose access to this workspace immediately.</p>
        {removeMember.isError && (
          <p style={{ color: 'var(--err)', marginTop: -8 }} role="alert">
            {trpcErrorMessage(removeMember.error, 'Member not removed. Try again.')}
          </p>
        )}
        <div className="tl-overlay-foot">
          <button type="button" className="lg-btn" onClick={() => setRemoveTarget(null)}>
            Cancel
          </button>
          <button
            type="button"
            className="lg-btn"
            style={DANGER_BTN}
            disabled={removeMember.isPending}
            onClick={() => removeTarget && removeMember.mutate({ userId: removeTarget })}
          >
            {removeMember.isPending ? 'Removing…' : 'Remove'}
          </button>
        </div>
      </Modal>

      <Modal
        open={!!revokeTarget}
        title={`Revoke invite for ${revoking?.email ?? 'this address'}?`}
        onClose={() => setRevokeTarget(null)}
      >
        <p>The invite link stops working immediately.</p>
        {revokeInvite.isError && (
          <p style={{ color: 'var(--err)', marginTop: -8 }} role="alert">
            {trpcErrorMessage(revokeInvite.error, 'Invite not revoked. Try again.')}
          </p>
        )}
        <div className="tl-overlay-foot">
          <button type="button" className="lg-btn" onClick={() => setRevokeTarget(null)}>
            Cancel
          </button>
          <button
            type="button"
            className="lg-btn"
            style={DANGER_BTN}
            disabled={revokeInvite.isPending}
            onClick={() => revokeTarget && revokeInvite.mutate({ id: revokeTarget })}
          >
            {revokeInvite.isPending ? 'Revoking…' : 'Revoke'}
          </button>
        </div>
      </Modal>
    </div>
  )
}
