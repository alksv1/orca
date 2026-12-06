import { describe, expect, it } from 'vitest'
import { classifyCheckOutcome } from './provider-check-summary'
import { classifyPRCheckRollupResult, summarizePRCheckRollup } from './pr-check-status'

describe('stale check runs', () => {
  it('counts a stale check run as failed in the PR check rollup', () => {
    const rollup = [{ name: 'lint', status: 'COMPLETED', conclusion: 'STALE' }]

    expect(summarizePRCheckRollup(rollup)).toMatchObject({ state: 'failure', failed: 1 })
    expect(classifyPRCheckRollupResult(rollup, true)).toEqual({
      final: true,
      verdict: 'failure',
      failingCheckNames: ['lint']
    })
    expect(classifyCheckOutcome({ status: 'completed', conclusion: 'stale' })).toBe('failed')
  })
})
