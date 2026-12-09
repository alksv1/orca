import { isFullGitObjectId } from '../git/refs/resolution/commit-object-ref'
import type { RawBitbucketPullRequest } from './pull-request-mappers'

export async function readBitbucketMergedPullRequestHead(
  raw: RawBitbucketPullRequest,
  readCommit: (path: string) => Promise<{ hash?: string } | null>
): Promise<string | undefined> {
  const source = raw.source?.commit
  const head = source?.hash?.trim().toLowerCase()
  if (!head || isFullGitObjectId(head)) {
    return head
  }
  // Bitbucket abbreviates PR commit IDs. Resolve the commit through the configured API host.
  const url = URL.parse(source?.links?.self?.href ?? '')
  const match = /^\/2\.0(\/repositories\/[^/]+\/[^/]+\/commit\/([0-9a-f]+))$/i.exec(
    url?.pathname ?? ''
  )
  if (!match || match[2].toLowerCase() !== head) {
    return undefined
  }
  const fullHead = (await readCommit(match[1]))?.hash?.trim().toLowerCase()
  return fullHead && fullHead.startsWith(head) && isFullGitObjectId(fullHead) ? fullHead : undefined
}
