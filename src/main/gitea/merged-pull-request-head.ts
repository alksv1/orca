import { isFullGitObjectId } from '../git/refs/resolution/commit-object-ref'
import { MergedReviewMembershipMemo } from '../source-control/merged-review-membership-memo'
import { requestJsonAtBase } from './api-request'

const mergedHeads = new MergedReviewMembershipMemo<string | undefined>({
  weight: () => 1,
  maxWeight: 500,
  ttl: (head) => (head ? 6 * 60 * 60_000 : 0)
})

type GitReference = { ref?: string; object?: { sha?: string } }

// The PR detail can report the live source tip after merge. Only the archived PR ref proves the merged head.
export function readGiteaMergedPullRequestHead(
  apiBase: string,
  repoPath: string,
  number: number
): Promise<string | undefined> {
  const ref = `pull/${number}/head`
  const path = `/repos/${repoPath}/git/refs/${ref}`
  return mergedHeads.read(`${apiBase}${path}`, async () => {
    const data = await requestJsonAtBase<GitReference | GitReference[]>(apiBase, path)
    const refs = Array.isArray(data) ? data : [data]
    const sha = refs.find((entry) => entry?.ref === `refs/${ref}`)?.object?.sha
    return typeof sha === 'string' && isFullGitObjectId(sha) ? sha : undefined
  })
}
