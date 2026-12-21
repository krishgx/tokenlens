'use client'

import { useCallback, useEffect, useId, useRef, useState } from 'react'
import Link from 'next/link'
import { usePathname, useRouter, useSearchParams } from 'next/navigation'
import { useWorkspace } from '../providers/WorkspaceProvider.tsx'
import { ThemeToggle } from './ThemeToggle.tsx'
import {
  IconLayoutDashboard,
  IconListDetails,
  IconKey,
  IconUsers,
  IconChartLine,
  IconBell,
  IconTargetArrow,
  IconTrendingUp,
  IconCreditCard,
  IconUsersGroup,
  IconDownload,
  IconAdjustmentsHorizontal,
  IconSearch,
  IconLogout,
  IconSelector,
  IconCheck,
} from '@tabler/icons-react'
import { signOut } from '../lib/auth-client.ts'
import { trpc } from '../trpc/client.ts'

type NavItem = { href: string; label: string; icon: React.ReactNode }
type NavSection = { title: string; items: NavItem[] }

const I = { size: 16, stroke: 1.6 } as const

// Only routes with a real router behind them appear here. Pages still backed by
// placeholder data (health, cache, environments, audit, providers, guardrails,
// traces) stay unlinked until their services exist.
const SECTIONS: NavSection[] = [
  {
    title: 'Monitor',
    items: [
      { href: '/dashboard', label: 'Overview', icon: <IconLayoutDashboard {...I} /> },
      { href: '/dashboard/logs', label: 'Requests', icon: <IconListDetails {...I} /> },
      { href: '/dashboard/analytics', label: 'Cost', icon: <IconChartLine {...I} /> },
      { href: '/dashboard/customers', label: 'Customers', icon: <IconUsers {...I} /> },
      { href: '/dashboard/forecasting', label: 'Forecast', icon: <IconTrendingUp {...I} /> },
    ],
  },
  {
    title: 'Control',
    items: [
      { href: '/dashboard/keys', label: 'Keys', icon: <IconKey {...I} /> },
      { href: '/dashboard/budget', label: 'Budgets', icon: <IconTargetArrow {...I} /> },
      { href: '/dashboard/budget?tab=alerts', label: 'Alerts', icon: <IconBell {...I} /> },
    ],
  },
  {
    title: 'Workspace',
    items: [
      { href: '/dashboard/settings?tab=team', label: 'Team', icon: <IconUsersGroup {...I} /> },
      { href: '/dashboard/billing', label: 'Billing', icon: <IconCreditCard {...I} /> },
      { href: '/dashboard/export', label: 'Export', icon: <IconDownload {...I} /> },
      { href: '/dashboard/settings', label: 'Settings', icon: <IconAdjustmentsHorizontal {...I} /> },
    ],
  },
]

function workspaceInitial(name: string): string {
  return name.trim().charAt(0).toUpperCase() || 'W'
}

const ROLE_LABEL: Record<string, string> = { admin: 'Admin', member: 'Member', viewer: 'Viewer' }

/**
 * The workspace block at the top of the sidebar. With one workspace it is a
 * static label; with several it opens a menu to switch, which reloads the
 * dashboard so every query refetches against the new workspace.
 */
function WorkspaceSwitcher({ activeName }: { activeName: string }) {
  const listQ = trpc.workspace.listMine.useQuery(undefined, { staleTime: 60_000 })
  const switchM = trpc.workspace.switch.useMutation()
  const [open, setOpen] = useState(false)
  const [failed, setFailed] = useState(false)
  const rootRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([])
  const menuId = useId()

  const workspaces = listQ.data ?? []
  const switchable = workspaces.length > 1
  const busy = switchM.isPending || switchM.isSuccess

  const close = useCallback((restoreFocus: boolean) => {
    setOpen(false)
    if (restoreFocus) triggerRef.current?.focus()
  }, [])

  // Focus the active workspace when the menu opens.
  useEffect(() => {
    if (!open) return
    const activeIdx = Math.max(0, workspaces.findIndex((w) => w.active))
    itemRefs.current[activeIdx]?.focus()
    // Only on open: re-running when the list refetches would steal focus.
  }, [open])

  useEffect(() => {
    if (!open) return
    function onPointerDown(e: PointerEvent) {
      if (!rootRef.current?.contains(e.target as Node)) close(false)
    }
    document.addEventListener('pointerdown', onPointerDown)
    return () => document.removeEventListener('pointerdown', onPointerDown)
  }, [open, close])

  const content = (
    <>
      <span className="dash-ws-mark" aria-hidden>
        {workspaceInitial(activeName)}
      </span>
      <span className="dash-ws-meta">
        <strong>{activeName}</strong>
        <span>Workspace</span>
      </span>
    </>
  )

  if (!switchable) {
    return (
      <div className="dash-ws" title={activeName}>
        {content}
      </div>
    )
  }

  function choose(id: string, active: boolean) {
    if (active) {
      close(true)
      return
    }
    setFailed(false)
    switchM.mutate(
      { workspaceId: id },
      {
        // Full navigation so no query or cached page from the old workspace survives.
        onSuccess: () => window.location.assign('/dashboard'),
        onError: () => {
          setFailed(true)
          itemRefs.current[workspaces.findIndex((w) => w.id === id)]?.focus()
        },
      },
    )
  }

  function onMenuKeyDown(e: React.KeyboardEvent<HTMLDivElement>) {
    const items = itemRefs.current.filter((el): el is HTMLButtonElement => el !== null)
    const idx = items.indexOf(document.activeElement as HTMLButtonElement)
    let next: number | null = null
    if (e.key === 'ArrowDown') next = (idx + 1) % items.length
    else if (e.key === 'ArrowUp') next = (idx - 1 + items.length) % items.length
    else if (e.key === 'Home') next = 0
    else if (e.key === 'End') next = items.length - 1
    else if (e.key === 'Escape') {
      e.preventDefault()
      close(true)
      return
    } else if (e.key === 'Tab') {
      // Leaving the menu closes it; focus continues to the next control.
      setOpen(false)
      return
    }
    if (next !== null) {
      e.preventDefault()
      items[next]?.focus()
    }
  }

  return (
    <div className="dash-ws-switch" ref={rootRef}>
      <button
        ref={triggerRef}
        type="button"
        className="dash-ws"
        title={activeName}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        onClick={() => setOpen((v) => !v)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown' && !open) {
            e.preventDefault()
            setOpen(true)
          }
        }}
      >
        {content}
        <IconSelector className="dash-ws-chevron" size={15} stroke={1.7} aria-hidden />
      </button>

      {open && (
        <div
          id={menuId}
          className="dash-ws-menu"
          role="menu"
          aria-label="Switch workspace"
          aria-busy={busy}
          onKeyDown={onMenuKeyDown}
        >
          <div className="dash-ws-menu-label" aria-hidden>
            Workspaces
          </div>
          {workspaces.map((w, i) => (
            <button
              key={w.id}
              ref={(el) => {
                itemRefs.current[i] = el
              }}
              type="button"
              role="menuitemradio"
              aria-checked={w.active}
              className="dash-ws-item"
              disabled={busy}
              onClick={() => choose(w.id, w.active)}
            >
              <span className="dash-ws-mark" aria-hidden>
                {workspaceInitial(w.name)}
              </span>
              <span className="dash-ws-meta">
                <strong>{w.name}</strong>
                <span>{ROLE_LABEL[w.role] ?? w.role}</span>
              </span>
              {w.active && <IconCheck className="dash-ws-check" size={15} stroke={2} aria-hidden />}
            </button>
          ))}
          {failed && (
            <p className="dash-ws-error" role="alert">
              Couldn&apos;t switch workspace. Try again.
            </p>
          )}
        </div>
      )}
    </div>
  )
}

export function Sidebar() {
  const pathname = usePathname()
  const search = useSearchParams()
  const router = useRouter()
  const { workspace, user } = useWorkspace()
  const tab = search.get('tab')
  const [q, setQ] = useState('')
  const searchRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key.toLowerCase() === 'k' && (e.metaKey || e.ctrlKey)) {
        e.preventDefault()
        searchRef.current?.focus()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  function isActive(item: NavItem): boolean {
    if (item.href === '/dashboard') return pathname === '/dashboard'
    if (item.label === 'Team') return pathname.startsWith('/dashboard/settings') && tab === 'team'
    if (item.label === 'Settings') return pathname.startsWith('/dashboard/settings') && tab !== 'team'
    if (item.label === 'Alerts') return pathname.startsWith('/dashboard/budget') && tab === 'alerts'
    if (item.label === 'Budgets') return pathname.startsWith('/dashboard/budget') && tab !== 'alerts'
    return pathname.startsWith(item.href.split('?')[0] ?? item.href)
  }

  return (
    <aside className="dash-side">
      <div className="dash-brand">
        <svg width="22" height="22" viewBox="0 0 24 24" aria-hidden>
          <rect x="2" y="2" width="20" height="20" rx="5" fill="var(--t1)" />
          <circle cx="11.5" cy="11.5" r="4.5" fill="none" stroke="var(--bg)" strokeWidth="2" />
          <path d="M15 15l3.5 3.5" stroke="var(--bg)" strokeWidth="2" strokeLinecap="round" />
        </svg>
        <span>TokenLens</span>
      </div>

      <WorkspaceSwitcher activeName={workspace.name} />

      <form
        className="dash-search"
        role="search"
        onSubmit={(e) => {
          e.preventDefault()
          router.push(q.trim() ? `/dashboard/logs?model=${encodeURIComponent(q.trim())}` : '/dashboard/logs')
        }}
      >
        <IconSearch size={14} stroke={1.8} />
        <input
          ref={searchRef}
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Search requests"
          aria-label="Find requests by model"
        />
        <kbd>⌘K</kbd>
      </form>

      <nav className="dash-nav" aria-label="Primary">
        {SECTIONS.map((section) => (
          <div key={section.title} className="nav-group">
            <div className="nav-label">{section.title}</div>
            {section.items.map((item) => {
              const on = isActive(item)
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  className="nav-item"
                  data-on={on}
                  aria-current={on ? 'page' : undefined}
                >
                  {item.icon}
                  <span>{item.label}</span>
                </Link>
              )
            })}
          </div>
        ))}
      </nav>

      <div className="dash-side-foot">
        <div className="dash-theme-row">
          <span>Theme</span>
          <ThemeToggle />
        </div>
        <div className="dash-user">
          <div className="dash-avatar" aria-hidden>
            {user.initials}
          </div>
          <div className="dash-user-meta">
            <div className="dash-user-name">{user.name ?? user.firstName}</div>
            <div className="dash-user-email">{user.email}</div>
          </div>
          <button
            type="button"
            className="dash-signout"
            title="Sign out"
            onClick={async () => {
              await signOut()
              router.push('/login')
            }}
          >
            <IconLogout size={15} stroke={1.7} />
            <span className="tl-sr">Sign out</span>
          </button>
        </div>
      </div>
    </aside>
  )
}
