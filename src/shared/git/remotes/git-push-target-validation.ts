import type { GitPushTarget } from '../../worktree/types'

const SAFE_REMOTE_NAME_SEGMENT = /^[A-Za-z0-9][A-Za-z0-9._-]*$/
const DNS_LABEL = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/
const NUMERIC_OR_HEX_TLD = /^(?:\d+|0x[0-9a-f]*)$/i
const SAFE_REPO_SEGMENT = /^[A-Za-z0-9_.-]+$/
const HTTPS_REMOTE_URL = /^https:\/\/([^/:@?#\\]+)(?::(\d{1,5}))?\/([^/?#\\]+)\/([^/?#\\]+)$/
const SCP_SSH_REMOTE_URL = /^git@([^/:@?#\\]+):([^/?#\\]+)\/([^/?#\\]+)$/
const SSH_REMOTE_URL = /^ssh:\/\/git@([^/:@?#\\]+)(?::(\d{1,5}))?\/([^/?#\\]+)\/([^/?#\\]+)$/
const MAX_REMOTE_URL_LENGTH = 2048

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function assertString(value: unknown, name: string): asserts value is string {
  if (typeof value !== 'string') {
    throw new Error(`Invalid PR push target ${name}.`)
  }
}

function isValidRemoteHostname(host: string): boolean {
  if (host.length > 253) {
    return false
  }
  const labels = host.split('.')
  if (labels.length < 2 || !labels.every((label) => DNS_LABEL.test(label))) {
    return false
  }
  // Reject decimal/octal/hex IPv4 literals (WHATWG "ends in a number") and RFC 6761 .localhost.
  const tld = labels.at(-1)
  return tld !== undefined && tld.toLowerCase() !== 'localhost' && !NUMERIC_OR_HEX_TLD.test(tld)
}

function isValidPort(port: string): boolean {
  return /^[1-9]\d{0,4}$/.test(port) && Number(port) <= 65535
}

function isValidRepoPath(owner: string, rawRepo: string): boolean {
  if (!SAFE_REPO_SEGMENT.test(owner) || owner === '.' || owner === '..') {
    return false
  }
  if (!SAFE_REPO_SEGMENT.test(rawRepo)) {
    return false
  }
  const repo = rawRepo.replace(/\.git$/i, '')
  return repo.length > 0 && repo !== '.' && repo !== '..'
}

function isValidRemoteParts(
  host: string | undefined,
  port: string | undefined,
  owner: string | undefined,
  rawRepo: string | undefined
): boolean {
  return (
    host !== undefined &&
    owner !== undefined &&
    rawRepo !== undefined &&
    isValidRemoteHostname(host) &&
    (port === undefined || isValidPort(port)) &&
    isValidRepoPath(owner, rawRepo)
  )
}

export function isSafeGitRemoteName(remoteName: string): boolean {
  if (remoteName.length === 0 || remoteName.length > 100) {
    return false
  }
  return remoteName.split('/').every((segment) => {
    // Slash-separated remotes still need concrete segments to prevent persisted push targets smuggling traversal.
    return (
      segment !== '' &&
      segment !== '.' &&
      segment !== '..' &&
      SAFE_REMOTE_NAME_SEGMENT.test(segment)
    )
  })
}

// Relay git.exec can add fork remotes; use the same URL rule as push-target RPCs.
export function isSafePushTargetRemoteUrl(remoteUrl: string): boolean {
  if (remoteUrl.length > MAX_REMOTE_URL_LENGTH) {
    return false
  }
  const urlMatch = HTTPS_REMOTE_URL.exec(remoteUrl) ?? SSH_REMOTE_URL.exec(remoteUrl)
  if (urlMatch) {
    return isValidRemoteParts(urlMatch[1], urlMatch[2], urlMatch[3], urlMatch[4])
  }
  const scpMatch = SCP_SSH_REMOTE_URL.exec(remoteUrl)
  return scpMatch ? isValidRemoteParts(scpMatch[1], undefined, scpMatch[2], scpMatch[3]) : false
}

export function assertValidGitPushTarget(target: unknown): asserts target is GitPushTarget {
  if (!isPlainRecord(target)) {
    throw new Error('Invalid PR push target.')
  }
  const { remoteName, branchName, remoteUrl } = target
  assertString(remoteName, 'remote name')
  assertString(branchName, 'branch name')
  if (!isSafeGitRemoteName(remoteName)) {
    throw new Error(`Invalid git remote name: ${remoteName}`)
  }
  if (!branchName || branchName.startsWith('-')) {
    throw new Error(`Invalid git branch name: ${branchName}`)
  }
  if (remoteUrl !== undefined) {
    assertString(remoteUrl, 'remote URL')
    if (!isSafePushTargetRemoteUrl(remoteUrl)) {
      throw new Error('Invalid PR push target remote URL.')
    }
  }
}
