import type { PRInfo } from '../../../shared/github/pull-requests/pull-request-types'
import type { Repo } from '../../../shared/repository/repo-types'
import type { PRCacheView } from '../../../shared/sidebar-list/feed-facts/workspace-review-facts'
import type { Worktree } from '../../../shared/worktree/types'
import { canonicalHostedReviewBranchIdentity } from '../../../shared/worktree/hosted-review/hosted-review-links'
import { isWorkspaceCleanupHeadLanded } from '../../../shared/workspace-cleanup/workspace-cleanup'
import type { LocalProjectWorktreeGitOptions } from '../../workspaces/execution-host/project-runtime-git-options'
import type {
  WorkspaceCleanupLocalGitEvidence,
  WorkspaceCleanupRefGitEvidence
} from './workspace-cleanup-git-evidence'
import type { WorkspaceCleanupHostedReview } from './workspace-cleanup-hosted-reviews'
import {
  readWorkspaceCleanupMergeEvidence,
  readWorkspaceCleanupUnpushedCommitCount,
  type WorkspaceCleanupRepoRefs
} from './workspace-cleanup-merge-evidence'

export async function readRefGitEvidence(
  worktree: Worktree,
  repo: Repo,
  prCache: PRCacheView<PRInfo>,
  repoRefs: WorkspaceCleanupRepoRefs,
  local: WorkspaceCleanupLocalGitEvidence,
  signal: AbortSignal | undefined,
  coordinatorBranch: string | null | undefined,
  localGitOptions: LocalProjectWorktreeGitOptions | undefined,
  hostedReview: WorkspaceCleanupHostedReview | undefined
): Promise<WorkspaceCleanupRefGitEvidence> {
  const missingCheckout = local.missingCheckout === true
  const effectiveWorktree =
    local.branch !== undefined ? { ...worktree, branch: local.branch } : worktree
  const merge = await readWorkspaceCleanupMergeEvidence(
    effectiveWorktree,
    repo,
    prCache,
    repoRefs,
    signal,
    coordinatorBranch,
    {
      missingCheckout,
      localGitOptions,
      hostedReview:
        canonicalHostedReviewBranchIdentity(effectiveWorktree.branch) ===
        canonicalHostedReviewBranchIdentity(worktree.branch)
          ? hostedReview
          : undefined
    }
  )
  const mergeField = merge ? { merge } : {}
  // Commits already in the base, a merged review or the coordinator's branch are not at risk, even after a squash rewrote them.
  if (isWorkspaceCleanupHeadLanded(merge)) {
    return { ...mergeField, unpushed: null }
  }
  if (local.upstreamAhead !== null && local.upstreamAhead > 0) {
    return { ...mergeField, unpushed: 'unpushed-commits' }
  }
  if (!local.clean) {
    return { ...mergeField, unpushed: null }
  }
  // A deleted remote branch still reads as an upstream 0 ahead; only `--remotes` proves the commits exist there.
  const unpushedCommitCount = await readWorkspaceCleanupUnpushedCommitCount(
    worktree,
    repo,
    repoRefs,
    missingCheckout,
    signal
  )
  return {
    ...mergeField,
    unpushed:
      unpushedCommitCount === null
        ? 'unknown-base'
        : unpushedCommitCount > 0
          ? 'unpushed-commits'
          : null,
    ...(unpushedCommitCount === 0 ? { headOnRemote: true } : {})
  }
}
