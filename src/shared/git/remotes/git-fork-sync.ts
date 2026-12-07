import {
  getProcessOutputFields,
  iterateProcessOutputLines
} from '../../process-observation/process-output-field-scanner'
import { normalizeGitHubRemoteHost, sameGitRemoteHost } from './git-remote-host-alias'
import { isLocalFilesystemRemote } from './git-remote-identity'

export type ForkSyncMode = 'ask' | 'safe-auto' | 'off'

export type GitForkSyncBlockedReason =
  | 'missing-origin'
  | 'missing-upstream'
  | 'upstream-mismatch'
  | 'missing-upstream-default-branch'
  | 'missing-origin-branch'
  | 'diverged'

export type GitForkSyncResult = {
  status: 'up-to-date' | 'synced' | 'blocked'
  reason?: GitForkSyncBlockedReason
  originRemote: string
  upstreamRemote: string
  branchName?: string
  ahead: number
  behind: number
}

export type GitForkSyncExpectedUpstream = {
  owner: string
  repo: string
  /** Absent legacy metadata inherits the origin remote's host. */
  host?: string
}

export type GitForkSyncRunner = (args: string[]) => Promise<{ stdout: string; stderr?: string }>

const DEFAULT_ORIGIN_REMOTE = 'origin'
const DEFAULT_UPSTREAM_REMOTE = 'upstream'
const DEFAULT_BRANCH_FALLBACKS = ['main', 'master']
const DEFAULT_FORK_HOST = 'github.com'
const FORK_REMOTE_PROTOCOLS = new Set(['git:', 'http:', 'https:', 'ssh:'])

type ForkRemoteIdentity = {
  host: string
  path: string
}

function parseRemoteHeadBranch(stdout: string): string | null {
  for (const line of iterateProcessOutputLines(stdout)) {
    const match = /^ref:\s+refs\/heads\/(.+?)\s+HEAD$/.exec(line.trim())
    if (match?.[1]) {
      return match[1]
    }
  }
  return null
}

function parseAheadBehind(stdout: string): { ahead: number; behind: number } {
  const [aheadRaw, behindRaw] = getProcessOutputFields(stdout, 2)
  return {
    ahead: Number.parseInt(aheadRaw ?? '0', 10) || 0,
    behind: Number.parseInt(behindRaw ?? '0', 10) || 0
  }
}

function cleanGitHubRemotePath(path: string): string | null {
  const normalized = path
    .replace(/^\/+/, '')
    .replace(/\/+$/, '')
    .replace(/\.git$/i, '')
  const parts = normalized.split('/').filter(Boolean)
  if (parts.length !== 2) {
    return null
  }
  return parts.join('/').toLowerCase()
}

/** GitHub Enterprise remotes keep their own host so a same-named github.com repo cannot pass as upstream. */
function parseForkRemoteIdentity(remoteUrl: string): ForkRemoteIdentity | null {
  const trimmed = remoteUrl.trim().replace(/^git\+/, '')
  if (!trimmed || isLocalFilesystemRemote(trimmed)) {
    return null
  }
  const shorthand = trimmed.match(/^github:([^/].+)$/i)
  if (shorthand) {
    const path = cleanGitHubRemotePath(shorthand[1])
    return path ? { host: DEFAULT_FORK_HOST, path } : null
  }

  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed)) {
    // Bare paths and Windows drives are local, not network remotes.
    const scpLike = trimmed.match(/^(?:[^@/:]+@)?([^:\s/]+):([^\s]+)$/)
    if (!scpLike) {
      return null
    }
    const path = cleanGitHubRemotePath(scpLike[2])
    return path ? { host: normalizeGitHubRemoteHost(scpLike[1]), path } : null
  }

  try {
    const url = new URL(trimmed)
    const protocol = url.protocol.toLowerCase()
    if (!FORK_REMOTE_PROTOCOLS.has(protocol)) {
      return null
    }
    const path = cleanGitHubRemotePath(url.pathname)
    // HTTP ports identify an API endpoint; SSH ports are transport-only.
    const host = protocol === 'http:' || protocol === 'https:' ? url.host : url.hostname
    return path ? { host: normalizeGitHubRemoteHost(host), path } : null
  } catch {
    return null
  }
}

function isUnknownRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

export function validateGitForkSyncExpectedUpstream(
  value: unknown,
  options: { required: true }
): GitForkSyncExpectedUpstream
export function validateGitForkSyncExpectedUpstream(
  value: unknown,
  options?: { required?: false }
): GitForkSyncExpectedUpstream | null
export function validateGitForkSyncExpectedUpstream(
  value: unknown,
  options: { required?: boolean } = {}
): GitForkSyncExpectedUpstream | null {
  if (value === undefined || value === null) {
    if (options.required) {
      throw new Error('Expected upstream is required.')
    }
    return null
  }
  if (!isUnknownRecord(value)) {
    throw new Error('Invalid expected upstream.')
  }
  const owner = typeof value.owner === 'string' ? value.owner.trim() : ''
  const repo = typeof value.repo === 'string' ? value.repo.trim() : ''
  const host = typeof value.host === 'string' ? value.host.trim() : ''
  if (!owner || !repo) {
    throw new Error('Invalid expected upstream.')
  }
  return host ? { owner, repo, host } : { owner, repo }
}

async function readForkRemoteIdentity(
  runGit: GitForkSyncRunner,
  remote: string
): Promise<ForkRemoteIdentity | null> {
  try {
    return parseForkRemoteIdentity((await runGit(['remote', 'get-url', remote])).stdout)
  } catch {
    return null
  }
}

async function fetchRemoteBranch(
  runGit: GitForkSyncRunner,
  remote: string,
  branchName: string
): Promise<boolean> {
  try {
    await runGit([
      'fetch',
      '--no-tags',
      '--prune',
      remote,
      `+refs/heads/${branchName}:refs/remotes/${remote}/${branchName}`
    ])
    return true
  } catch {
    return false
  }
}

async function resolveCommit(runGit: GitForkSyncRunner, ref: string): Promise<string | null> {
  try {
    return (await runGit(['rev-parse', '--verify', `${ref}^{commit}`])).stdout.trim() || null
  } catch {
    return null
  }
}

async function resolveRemoteDefaultBranch(
  runGit: GitForkSyncRunner,
  remote: string
): Promise<string | null> {
  try {
    const { stdout } = await runGit(['ls-remote', '--symref', remote, 'HEAD'])
    const branchName = parseRemoteHeadBranch(stdout)
    if (branchName) {
      return branchName
    }
  } catch {
    // Offline/stale metadata may still leave common default refs usable for conservative fast-forward checks.
  }

  for (const branchName of DEFAULT_BRANCH_FALLBACKS) {
    try {
      await runGit(['rev-parse', '--verify', `refs/remotes/${remote}/${branchName}^{commit}`])
      return branchName
    } catch {
      // Try the next common default branch.
    }
  }
  return null
}

async function isAncestor(
  runGit: GitForkSyncRunner,
  ancestorOid: string,
  descendantOid: string
): Promise<boolean> {
  try {
    await runGit(['merge-base', '--is-ancestor', ancestorOid, descendantOid])
    return true
  } catch {
    return false
  }
}

export async function syncForkDefaultBranch(
  runGit: GitForkSyncRunner,
  options: {
    originRemote?: string
    upstreamRemote?: string
    expectedUpstream?: GitForkSyncExpectedUpstream | null
    resolveForkParent?: (originPath: string) => Promise<GitForkSyncExpectedUpstream | null>
  } = {}
): Promise<GitForkSyncResult> {
  const originRemote = options.originRemote ?? DEFAULT_ORIGIN_REMOTE
  const upstreamRemote = options.upstreamRemote ?? DEFAULT_UPSTREAM_REMOTE
  const expectedUpstream = validateGitForkSyncExpectedUpstream(options.expectedUpstream)
  const baseResult = { originRemote, upstreamRemote, ahead: 0, behind: 0 }
  const { stdout: remoteStdout } = await runGit(['remote'])
  const remotes = new Set(
    Array.from(iterateProcessOutputLines(remoteStdout), (line) => line.trim())
  )
  if (!remotes.has(originRemote)) {
    return { ...baseResult, status: 'blocked', reason: 'missing-origin' }
  }
  if (!remotes.has(upstreamRemote)) {
    return { ...baseResult, status: 'blocked', reason: 'missing-upstream' }
  }
  if (expectedUpstream) {
    const expectedPath = `${expectedUpstream.owner}/${expectedUpstream.repo}`.toLowerCase()
    const upstreamIdentity = await readForkRemoteIdentity(runGit, upstreamRemote)
    const originIdentity = await readForkRemoteIdentity(runGit, originRemote)
    // Legacy upstream metadata has no host; then the fork is assumed to share origin's host.
    const expectedHost = normalizeGitHubRemoteHost(
      expectedUpstream.host?.trim() || originIdentity?.host || DEFAULT_FORK_HOST
    )
    const upstreamPath = upstreamIdentity?.path ?? null
    const upstreamHost = upstreamIdentity?.host ?? null
    const upstreamMatchesSaved =
      upstreamPath === expectedPath && sameGitRemoteHost(upstreamHost, expectedHost)
    const originHostAgrees =
      originIdentity === null || sameGitRemoteHost(originIdentity.host, expectedHost)
    if (!upstreamMatchesSaved || !originHostAgrees) {
      // A fork linked as its own project saves itself as repo.upstream; verify the real GitHub parent.
      const originIsSavedUpstream =
        originIdentity !== null &&
        originIdentity.path === expectedPath &&
        sameGitRemoteHost(originIdentity.host, expectedHost)
      const parent =
        originIsSavedUpstream && options.resolveForkParent
          ? await options.resolveForkParent(expectedPath)
          : null
      const parentOwner = parent?.owner.trim()
      const parentRepo = parent?.repo.trim()
      const parentMatches =
        parent !== null &&
        !!parentOwner &&
        !!parentRepo &&
        `${parentOwner}/${parentRepo}`.toLowerCase() === upstreamPath &&
        sameGitRemoteHost(normalizeGitHubRemoteHost(parent.host ?? expectedHost), upstreamHost)
      if (!parentMatches) {
        return { ...baseResult, status: 'blocked', reason: 'upstream-mismatch' }
      }
    }
  }

  const branchName = await resolveRemoteDefaultBranch(runGit, upstreamRemote)
  if (!branchName) {
    return { ...baseResult, status: 'blocked', reason: 'missing-upstream-default-branch' }
  }
  await runGit(['check-ref-format', `refs/heads/${branchName}`])

  const originRef = `refs/remotes/${originRemote}/${branchName}`
  const upstreamRef = `refs/remotes/${upstreamRemote}/${branchName}`
  const resultWithBranch = { ...baseResult, branchName }

  if (!(await fetchRemoteBranch(runGit, upstreamRemote, branchName))) {
    return { ...resultWithBranch, status: 'blocked', reason: 'missing-upstream-default-branch' }
  }
  if (!(await fetchRemoteBranch(runGit, originRemote, branchName))) {
    return { ...resultWithBranch, status: 'blocked', reason: 'missing-origin-branch' }
  }

  const upstreamOid = await resolveCommit(runGit, upstreamRef)
  if (!upstreamOid) {
    return { ...resultWithBranch, status: 'blocked', reason: 'missing-upstream-default-branch' }
  }
  const originOid = await resolveCommit(runGit, originRef)
  if (!originOid) {
    return { ...resultWithBranch, status: 'blocked', reason: 'missing-origin-branch' }
  }

  const counts =
    originOid === upstreamOid && /^(?:[0-9a-fA-F]{40}|[0-9a-fA-F]{64})$/.test(originOid)
      ? { ahead: 0, behind: 0 }
      : parseAheadBehind(
          (await runGit(['rev-list', '--left-right', '--count', `${originOid}...${upstreamOid}`]))
            .stdout
        )

  if (counts.ahead > 0 || !(await isAncestor(runGit, originOid, upstreamOid))) {
    return { ...resultWithBranch, ...counts, status: 'blocked', reason: 'diverged' }
  }
  if (counts.behind === 0) {
    return { ...resultWithBranch, ...counts, status: 'up-to-date' }
  }

  await runGit(['push', originRemote, `${upstreamOid}:refs/heads/${branchName}`])
  await fetchRemoteBranch(runGit, originRemote, branchName)
  return { ...resultWithBranch, ...counts, status: 'synced' }
}
