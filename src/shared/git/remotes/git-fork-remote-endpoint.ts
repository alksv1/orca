import { isUnresolvedSshHostAlias, normalizeGitHubRemoteHost } from './git-remote-host-alias'
import { isLocalFilesystemRemote } from './git-remote-identity'

const DEFAULT_FORK_HOST = 'github.com'
const FORK_REMOTE_PROTOCOLS = new Set(['git:', 'http:', 'https:', 'ssh:'])
const HTTP_DEFAULT_PORTS: Record<string, number | undefined> = { 'http:': 80, 'https:': 443 }

type ForkRemoteTransport = 'ssh' | 'http' | 'git'
/** Saved metadata names no transport, so its endpoint can only prove a host. */
type ForkRemoteEndpointTransport = ForkRemoteTransport | 'unknown'

export type ForkRemoteIdentity = {
  host: string
  /** Only HTTP(S) ports identify an endpoint; transport ports are ignored. */
  port: number | null
  transport: ForkRemoteTransport
  path: string
}

export type ForkRemoteEndpoint = {
  host: string
  port: number | null
  transport: ForkRemoteEndpointTransport
  /** A dotless SSH alias that `remote get-url` cannot expand, so its host is unknown. */
  unresolvedAlias: boolean
}

/** Expand an OpenSSH `Host` alias to its `HostName`; the main process owns `ssh -G`. */
export type ForkRemoteHostAliasResolver = (aliasHost: string) => Promise<string | null>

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
export function parseForkRemoteIdentity(remoteUrl: string): ForkRemoteIdentity | null {
  const trimmed = remoteUrl.trim().replace(/^git\+/, '')
  if (!trimmed || isLocalFilesystemRemote(trimmed)) {
    return null
  }
  const shorthand = trimmed.match(/^github:([^/].+)$/i)
  if (shorthand) {
    const path = cleanGitHubRemotePath(shorthand[1])
    // The gh shorthand names the HTTPS endpoint github.com serves.
    return path
      ? {
          host: DEFAULT_FORK_HOST,
          port: HTTP_DEFAULT_PORTS['https:'] ?? null,
          transport: 'http',
          path
        }
      : null
  }

  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed)) {
    // Bare paths and Windows drives are local, not network remotes.
    const scpLike = trimmed.match(/^(?:[^@/:]+@)?([^:\s/]+):([^\s]+)$/)
    if (!scpLike) {
      return null
    }
    const path = cleanGitHubRemotePath(scpLike[2])
    return path
      ? { host: normalizeGitHubRemoteHost(scpLike[1]), port: null, transport: 'ssh', path }
      : null
  }

  try {
    const url = new URL(trimmed)
    const protocol = url.protocol.toLowerCase()
    if (!FORK_REMOTE_PROTOCOLS.has(protocol)) {
      return null
    }
    const path = cleanGitHubRemotePath(url.pathname)
    if (!path) {
      return null
    }
    const defaultPort = HTTP_DEFAULT_PORTS[protocol]
    // HTTP(S) ports identify an API endpoint; SSH and git ports are transport-only.
    const httpPort =
      defaultPort === undefined ? null : url.port ? Number.parseInt(url.port, 10) : defaultPort
    const transport: ForkRemoteTransport =
      defaultPort === undefined ? (protocol === 'git:' ? 'git' : 'ssh') : 'http'
    return { host: normalizeGitHubRemoteHost(url.hostname), port: httpPort, transport, path }
  } catch {
    return null
  }
}

function normalizeForkRemoteEndpoint(identity: ForkRemoteIdentity): ForkRemoteEndpoint {
  // A dotless SSH host is an OpenSSH Host alias, not a DNS name, so it proves no host on its own.
  const unresolvedAlias = identity.transport === 'ssh' && isUnresolvedSshHostAlias(identity.host)
  return {
    host: identity.host,
    port: identity.port,
    transport: identity.transport,
    unresolvedAlias
  }
}

/** Resolve an SSH Host alias before comparing; an unresolvable alias stays unknown, never guessed. */
export async function expandForkRemoteEndpoint(
  identity: ForkRemoteIdentity,
  resolveAlias: ForkRemoteHostAliasResolver | undefined
): Promise<ForkRemoteEndpoint> {
  const endpoint = normalizeForkRemoteEndpoint(identity)
  if (!endpoint.unresolvedAlias || !resolveAlias) {
    return endpoint
  }
  const resolvedHost = (await resolveAlias(identity.host).catch(() => null))?.trim()
  if (!resolvedHost || isUnresolvedSshHostAlias(resolvedHost)) {
    return endpoint
  }
  return { ...endpoint, host: normalizeGitHubRemoteHost(resolvedHost), unresolvedAlias: false }
}

/** A host only proves identity once an alias is expanded; never treat `github-work` as a DNS name. */
export function knownForkRemoteHost(endpoint: ForkRemoteEndpoint | null): string | undefined {
  return endpoint && !endpoint.unresolvedAlias ? endpoint.host : undefined
}

/** Saved upstream metadata holds a forge host, optionally carrying the HTTP port of its API endpoint. */
export function savedForkUpstreamEndpoint(host: string | undefined): ForkRemoteEndpoint {
  const saved = host?.trim().toLowerCase() || DEFAULT_FORK_HOST
  const portMatch = /^(.*?):(\d+)$/.exec(saved)
  const port = portMatch?.[2] ? Number.parseInt(portMatch[2], 10) : null
  return {
    host: normalizeGitHubRemoteHost(portMatch?.[1] ?? saved),
    port,
    // A saved host with no port proves the server only; an explicit port pins the HTTP endpoint.
    transport: port === null ? 'unknown' : 'http',
    // Saved metadata records a resolved forge host, never an OpenSSH alias.
    unresolvedAlias: false
  }
}

/**
 * Both sides must name the same host. Only when both sides are HTTP(S) does the port have to match:
 * SSH and git ports are transport-only, and saved metadata names no transport at all.
 */
export function sameForkRemoteEndpoint(
  left: ForkRemoteEndpoint | null,
  right: ForkRemoteEndpoint | null
): boolean {
  if (!left || !right) {
    return false
  }
  // An unexpanded alias names no host, so it cannot prove a mismatch by itself.
  if (left.unresolvedAlias || right.unresolvedAlias) {
    return true
  }
  if (left.host !== right.host) {
    return false
  }
  if (left.transport !== 'http' || right.transport !== 'http') {
    return true
  }
  return left.port === right.port
}
