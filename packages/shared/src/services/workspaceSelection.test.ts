import { describe, test, expect } from 'bun:test'
import { isWorkspaceId, pickActiveMembership, type WorkspaceMembership } from './workspaceSelection.ts'

const OWN = '11111111-1111-4111-8111-111111111111'
const INVITED = '22222222-2222-4222-8222-222222222222'
const FOREIGN = '33333333-3333-4333-8333-333333333333'

function membership(id: string, role: WorkspaceMembership['role']): WorkspaceMembership {
  return {
    workspace: { id, name: `ws ${id.slice(0, 4)}` } as WorkspaceMembership['workspace'],
    role,
  }
}

// Oldest first, as the repository returns them.
const memberships = [membership(OWN, 'admin'), membership(INVITED, 'member')]

describe('pickActiveMembership', () => {
  test('preferred workspace the user belongs to wins, with its role', () => {
    const picked = pickActiveMembership(memberships, INVITED)
    expect(picked?.workspace.id).toBe(INVITED)
    expect(picked?.role).toBe('member')
  })

  test('preferred id is matched case-insensitively', () => {
    expect(pickActiveMembership(memberships, INVITED.toUpperCase())?.workspace.id).toBe(INVITED)
  })

  test('preferred workspace the user is not a member of falls back to the oldest', () => {
    const picked = pickActiveMembership(memberships, FOREIGN)
    expect(picked?.workspace.id).toBe(OWN)
    expect(picked?.role).toBe('admin')
  })

  test('no preference returns the oldest membership', () => {
    expect(pickActiveMembership(memberships, null)?.workspace.id).toBe(OWN)
  })

  test('no memberships returns null, even with a preference', () => {
    expect(pickActiveMembership([], null)).toBeNull()
    expect(pickActiveMembership([], INVITED)).toBeNull()
  })

  test('malformed preference is ignored', () => {
    for (const bad of ['', 'not-a-uuid', `${INVITED}x`, `'; drop table workspaces; --`, INVITED.replace(/-/g, '')]) {
      expect(pickActiveMembership(memberships, bad)?.workspace.id).toBe(OWN)
    }
  })
})

describe('isWorkspaceId', () => {
  test('accepts UUIDs and rejects everything else', () => {
    expect(isWorkspaceId(OWN)).toBe(true)
    expect(isWorkspaceId('abc')).toBe(false)
    expect(isWorkspaceId(undefined)).toBe(false)
    expect(isWorkspaceId(42)).toBe(false)
  })
})
