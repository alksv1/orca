import { describe, expect, it } from 'vitest'
import type { WorktreeMeta } from '../../../shared/worktree/meta-types'
import { composeWorktreeId } from '../../../shared/worktree/id'
import {
  cleanupUnusedWorktreePushTargetRemoteWithExec,
  sameGitHubRemoteUrl,
  type GitRemoteExec
} from './worktree-push-target-cleanup'
import { findRemoteForUrl } from './worktree-push-target-setup'

function metaWithRemoteUrl(remoteName: string, remoteUrl: string): WorktreeMeta {
  return {
    displayName: 'pr',
    comment: '',
    linkedIssue: null,
    linkedPR: null,
    linkedLinearIssue: null,
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 0,
    pushTarget: { remoteName, branchName: 'feat', remoteUrl, remoteCreated: true }
  }
}

describe('host-aware GHES fork remote equivalence', () => {
  it.each([
    ['https://ghe.example.com/Alice/App.git', 'git@ghe.example.com:alice/app.git'],
    ['https://GHE.Example.COM/Alice/App', 'ssh://git@ghe.example.com:2222/alice/app.git'],
    ['https://ghe.example.com/alice/app.git', 'ssh://git@ssh.ghe.example.com:443/alice/app.git'],
    ['git@ghe.example.com:alice/app.git', 'ssh://git@ssh.ghe.example.com:443/alice/app.git'],
    ['git@ghe.example.com:alice/app.git', 'ssh://git@ghe.example.com:22/alice/app.git'],
    ['git@github.com:alice/app.git', 'ssh://git@ssh.github.com:443/alice/app'],
    ['https://ghe.example.com:8443/Alice/App.git', 'https://ghe.example.com:8443/alice/app']
  ])('matches equivalent URLs %s and %s', (left, right) => {
    expect(sameGitHubRemoteUrl(left, right)).toBe(true)
  })

  it.each([
    ['https://github.com/alice/app.git', 'https://ghe.example.com/alice/app.git'],
    ['https://ghe-one.example.com/alice/app.git', 'git@ghe-two.example.com:alice/app.git'],
    [
      'ssh://git@ghe.example.com:2223/alice/app.git',
      'ssh://git@ghe.example.com:2222/alice/app.git'
    ],
    ['ssh://git@ghe.example.com:2222/alice/app.git', 'git@ghe.example.com:alice/app.git'],
    ['https://ghe.example.com/alice/app.git', 'ssh://git@ssh.ghe.example.com:2222/alice/app.git'],
    [
      'ssh://git@ghe.example.com:2222/alice/app.git',
      'ssh://git@ssh.ghe.example.com:2222/alice/app.git'
    ],
    ['https://ghe.example.com:8443/alice/app.git', 'https://ghe.example.com:9443/alice/app.git'],
    ['https://ghe.example.com/alice/app.git', 'https://ssh.ghe.example.com/alice/app.git']
  ])('rejects mismatched hosts or SSH ports for %s and %s', (left, right) => {
    expect(sameGitHubRemoteUrl(left, right)).toBe(false)
  })

  it('reuses matching GHES remotes without matching github.com or distinct SSH ports', async () => {
    const execGit: GitRemoteExec = async () => ({
      stdout: [
        'pr-dotcom\thttps://github.com/alice/app.git (fetch)',
        'pr-ghes\tgit@ghe.example.com:alice/app.git (fetch)',
        'pr-port-2223\tssh://git@ghe.example.com:2223/alice/app.git (fetch)'
      ].join('\n')
    })

    expect(await findRemoteForUrl(execGit, '/repo', 'https://ghe.example.com/Alice/App.git')).toBe(
      'pr-ghes'
    )
    expect(
      await findRemoteForUrl(execGit, '/repo', 'ssh://git@ssh.ghe.example.com:443/alice/app.git')
    ).toBe('pr-ghes')
    expect(
      await findRemoteForUrl(execGit, '/repo', 'ssh://git@ghe.example.com:2222/alice/app.git')
    ).toBeNull()
  })

  it('cleans up equivalent GHES remotes, keeps shared ones, and guards different hosts', async () => {
    const runCleanup = async (configuredUrl: string, otherUrl?: string): Promise<string[][]> => {
      const removed: string[][] = []
      const execGit: GitRemoteExec = async (args) => {
        if (args[0] === 'remote' && args[1] === 'get-url') {
          return { stdout: `${configuredUrl}\n` }
        }
        if (args[0] === 'remote' && args[1] === 'remove') {
          removed.push(args)
        }
        return { stdout: '' }
      }
      const meta: Record<string, WorktreeMeta> = otherUrl
        ? { [composeWorktreeId('repo-1', '/wt-other')]: metaWithRemoteUrl('pr-other', otherUrl) }
        : {}
      await cleanupUnusedWorktreePushTargetRemoteWithExec(
        '/repo',
        composeWorktreeId('repo-1', '/wt-removed'),
        {
          remoteName: 'pr-alice-app',
          branchName: 'feat',
          remoteUrl: 'https://ghe.example.com/alice/app.git',
          remoteCreated: true
        },
        { getAllWorktreeMeta: () => meta },
        execGit
      )
      return removed
    }
    expect(await runCleanup('git@ghe.example.com:Alice/App')).toEqual([
      ['remote', 'remove', 'pr-alice-app']
    ])
    expect(
      await runCleanup(
        'git@ghe.example.com:alice/app.git',
        'ssh://git@ssh.ghe.example.com:443/alice/app.git'
      )
    ).toEqual([])
    expect(await runCleanup('https://github.com/alice/app.git')).toEqual([])
  })
})
