import {
  getRepoExecutionHostId,
  getWorktreeExecutionHostId
} from '../../../shared/execution-host/execution-host'
import type { PRInfo } from '../../../shared/github/pull-requests/pull-request-types'
import { isFolderRepo } from '../../../shared/repository/repo-kind'
import type { Repo } from '../../../shared/repository/repo-types'
import {
  readWorkspaceReviewPR,
  type PRCacheView
} from '../../../shared/sidebar-list/feed-facts/workspace-review-facts'
import type { HostedReviewInfo } from '../../../shared/source-control/hosted-review/hosted-review-contracts'
import type { Worktree } from '../../../shared/worktree/types'
import {
  getPersistedWorkspaceCleanupActivityAt,
  isWorkspaceOldForCleanup
} from '../../../shared/workspace-cleanup/workspace-cleanup'
import { getForgeProviderForRepository } from '../../source-control/forge-provider-detection'
import type { ForgeProviderId } from '../../source-control/forge-provider'
import { isFullGitObjectId } from '../../git/refs/resolution/commit-object-ref'
import { mergedReviewHeadIsEquivalent } from '../../source-control/merged-review-head-equivalence'
import {
  readCachedHostedReviewForBranch,
  readHostedReviewForBranch
} from '../../source-control/hosted-review'
import { guardWslUncPathAccess } from '../../wsl/filesystem/wsl-unc-access-gate'
import type { LocalProjectWorktreeGitOptions } from '../../workspaces/execution-host/project-runtime-git-options'
import {
  mapWorkspaceCleanupWithConcurrency,
  WORKSPACE_CLEANUP_GIT_READ_TIMEOUT_MS,
  WorkspaceCleanupScanCancelledError,
  withWorkspaceCleanupTimeout
} from './workspace-cleanup-scan-primitives'

export type WorkspaceCleanupHostedReview = Pick<
  HostedReviewInfo,
  'number' | 'state' | 'headSha' | 'confirmedContainedHeadOid' | 'baseRefName'
> & { provider: Exclude<HostedReviewInfo['provider'], 'unsupported'> }

export function readWorkspaceCleanupReview(
  worktree: Worktree,
  repo: Repo,
  prCache: PRCacheView<PRInfo>,
  hostedReview?: WorkspaceCleanupHostedReview
): WorkspaceCleanupHostedReview | null {
  if (hostedReview) {
    return hostedReview
  }
  const pr = readWorkspaceReviewPR(worktree, repo, prCache)
  return pr
    ? {
        provider: 'github',
        number: pr.number,
        state: pr.state,
        headSha: pr.headSha,
        confirmedContainedHeadOid: pr.confirmedContainedHeadOid
      }
    : null
}

export async function loadWorkspaceCleanupHostedReviews(args: {
  repo: Repo
  candidateWorktrees: readonly Worktree[]
  prCache: PRCacheView<PRInfo>
  localGitOptions?: LocalProjectWorktreeGitOptions
  scannedAt: number
  targetWorktreeIds?: ReadonlySet<string>
  skipGitWorktreeIds: ReadonlySet<string>
  signal?: AbortSignal
}): Promise<ReadonlyMap<string, WorkspaceCleanupHostedReview>> {
  const { repo, candidateWorktrees, prCache, localGitOptions, signal } = args
  const reviews = new Map<string, WorkspaceCleanupHostedReview>()
  if (isFolderRepo(repo)) {
    return reviews
  }
  const executionHostId = getRepoExecutionHostId(repo)
  const context = {
    repoPath: repo.path,
    executionHostId,
    localGitExecOptions: {
      ...localGitOptions,
      ghAccount: repo.ghAccount,
      admissionTier: 'background' as const
    }
  }
  const rows = candidateWorktrees.filter(
    (worktree) =>
      !worktree.isMainWorktree &&
      getWorktreeExecutionHostId(worktree, repo) === executionHostId &&
      !readWorkspaceReviewPR(worktree, repo, prCache)
  )
  const inputFor = (worktree: Worktree) => ({
    ...context,
    branch: worktree.branch,
    currentHeadOid: worktree.head,
    linkedGitLabMR: worktree.linkedGitLabMR,
    linkedBitbucketPR: worktree.linkedBitbucketPR,
    linkedAzureDevOpsPR: worktree.linkedAzureDevOpsPR,
    linkedGiteaPR: worktree.linkedGiteaPR
  })
  const refresh = args.targetWorktreeIds
    ? rows
    : rows.filter(
        (worktree) =>
          !args.skipGitWorktreeIds.has(worktree.id) &&
          !worktree.isPinned &&
          (worktree.prunable === true ||
            isWorkspaceOldForCleanup(
              {
                isArchived: worktree.isArchived,
                lastActivityAt: getPersistedWorkspaceCleanupActivityAt(worktree)
              },
              args.scannedAt
            ))
      )
  let providerId: ForgeProviderId | undefined
  if (refresh.length > 0) {
    try {
      await withWorkspaceCleanupTimeout(
        (deadline) =>
          guardWslUncPathAccess(
            repo.path,
            async () => {
              const provider = await getForgeProviderForRepository(context)
              if (deadline.aborted) {
                return
              }
              providerId = provider?.id
              if (!provider || provider.id === 'github') {
                return
              }
              const includeMergedHistory = provider.id === 'bitbucket'
              await mapWorkspaceCleanupWithConcurrency(refresh, 3, async (worktree) => {
                if (!deadline.aborted) {
                  await readHostedReviewForBranch(
                    { ...inputFor(worktree), includeMergedHistory },
                    provider
                  ).catch(() => null)
                }
              })
            },
            localGitOptions
          ),
        WORKSPACE_CLEANUP_GIT_READ_TIMEOUT_MS,
        'Timed out refreshing hosted reviews.',
        signal
      )
    } catch (error) {
      if (error instanceof WorkspaceCleanupScanCancelledError) {
        throw error
      }
    }
  }
  for (const worktree of rows) {
    const input = inputFor(worktree)
    const review =
      readCachedHostedReviewForBranch({ ...input, includeMergedHistory: true }) ??
      readCachedHostedReviewForBranch(input)
    if (
      review &&
      review.provider !== 'github' &&
      review.provider !== 'unsupported' &&
      (!providerId || review.provider === providerId)
    ) {
      reviews.set(worktree.id, {
        provider: review.provider,
        number: review.number,
        state: review.state,
        headSha: review.headSha,
        baseRefName: review.baseRefName,
        confirmedContainedHeadOid: review.confirmedContainedHeadOid
      })
    }
  }
  return reviews
}

export async function mergedReviewContainsHead(args: {
  review: WorkspaceCleanupHostedReview
  headOid: string
  git: (argv: string[]) => Promise<{ stdout: string }>
  gitCwd: string
  localGitOptions?: LocalProjectWorktreeGitOptions
  signal: AbortSignal
}): Promise<boolean> {
  const { review, headOid, git, gitCwd, localGitOptions, signal } = args
  const head = headOid.toLowerCase()
  const reviewHead = review.headSha?.trim().toLowerCase()
  if (reviewHead === head || review.confirmedContainedHeadOid?.trim().toLowerCase() === head) {
    return true
  }
  if (review.provider === 'github' || !reviewHead || !isFullGitObjectId(reviewHead)) {
    return false
  }
  try {
    const base = (await git(['merge-base', head, reviewHead])).stdout.trim()
    if (base === head) {
      return true
    }
    // Descendants of the reviewed tip have additional commits, even when their trees match.
    return (
      base !== reviewHead &&
      (await mergedReviewHeadIsEquivalent({
        repoPath: gitCwd,
        localGitOptions: localGitOptions ?? {},
        reviewHeadOid: reviewHead,
        baseBranchName: review.baseRefName?.replace(/^refs\/heads\//, ''),
        headOid: head,
        signal
      }))
    )
  } catch {
    return false
  }
}
