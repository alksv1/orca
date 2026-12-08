import { describe, expect, it } from 'vitest'
import { assertValidGitPushTarget } from './git-push-target-validation'

describe('git push target remote URL validation', () => {
  it.each([
    'https://github.com/octocat/hello-world.git',
    'https://ghe.example.com:8443/fork-user/app.git',
    'https://ghe.corp2/fork-user/app.git',
    'https://ghe.internal/fork-user/app.git',
    'https://ghe.local/fork-user/app.git',
    'https://ghe.xn--p1ai/org/.github',
    'git@ghe.example.com:fork-user/app.git',
    'ssh://git@ghe.example.com:2222/fork-user/app.git',
    'ssh://git@ssh.ghe.example.com:443/fork-user/app.git'
  ])('accepts valid GitHub and GHES remote URL: %s', (remoteUrl) => {
    expect(() =>
      assertValidGitPushTarget({ remoteName: 'pr-fork', branchName: 'feat', remoteUrl })
    ).not.toThrow()
  })

  it.each([
    'file:///tmp/repo.git',
    'ext::sh -c id',
    'http://ghe.example.com/o/r.git',
    '--upload-pack=evil',
    'https://-ghe.example.com/o/r.git',
    'https://user:pass@ghe.example.com/o/r.git',
    'ssh://user@ghe.example.com/o/r.git',
    'ssh://git:pass@ghe.example.com/o/r.git',
    'https://ghe.example.com/o/r.git?x=1',
    'https://ghe.example.com/o/r.git#top',
    'https://ghe.example.com/o/r.git\n',
    ' https://ghe.example.com/o/r.git',
    'https://ghe.example.com/../r.git',
    'https://ghe.example.com/o/.git',
    'https://ghe.example.com/o/..git',
    'https://ghe.example.com/o/r/extra.git',
    'https://ghe.example.com/only-one.git',
    'https://localhost/o/r.git',
    'https://foo.localhost/o/r.git',
    'git@Foo.LOCALHOST:o/r.git',
    'https://127.0.0.1/o/r.git',
    'https://0177.0.0.0x1/o/r.git',
    'https://127.0.0.0x/o/r.git',
    'https://[::1]/o/r.git',
    'https://ghe..example.com/o/r.git',
    'https://ghe.example.com:65536/o/r.git',
    'https://ghe.example.com:0/o/r.git'
  ])('rejects unsafe or malformed remote URL: %s', (remoteUrl) => {
    expect(() =>
      assertValidGitPushTarget({ remoteName: 'pr-fork', branchName: 'feat', remoteUrl })
    ).toThrow('Invalid PR push target remote URL.')
  })
})
