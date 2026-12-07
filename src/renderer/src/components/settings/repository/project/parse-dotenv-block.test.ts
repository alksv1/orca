import { describe, expect, it } from 'vitest'
import { parseDotenvBlock } from './parse-dotenv-block'

function values(text: string): Record<string, string> {
  return Object.fromEntries(parseDotenvBlock(text).entries)
}

describe('parseDotenvBlock', () => {
  it('keeps double-quoted backslashes literal instead of expanding them twice', () => {
    expect(
      values('WINDOWS_PATH="C:\\\\new\\\\tools\\\\bin"\nLITERAL="\\\\n"\nESCAPED="a\\nb\\"c"')
    ).toEqual({
      WINDOWS_PATH: 'C:\\new\\tools\\bin',
      LITERAL: '\\n',
      ESCAPED: 'a\nb"c'
    })
  })

  it('keeps single-quoted values literal', () => {
    expect(values("RAW='C:\\\\tools'\nPATH_LIKE='a\\nb'")).toEqual({
      RAW: 'C:\\\\tools',
      PATH_LIKE: 'a\\nb'
    })
  })

  it('strips inline comments outside quotes and whitespace around them', () => {
    expect(values('KEY="value" # local\nURL=postgres://x/db # local\nPLAIN=abc\t# note')).toEqual({
      KEY: 'value',
      URL: 'postgres://x/db',
      PLAIN: 'abc'
    })
  })

  it('keeps # inside quotes and non-comment unquoted tokens', () => {
    expect(values('COLOR="#fff"\nPASS="a#b"\nTOKEN=\'a#b\'\nFRAGMENT=http://h/p#frag')).toEqual({
      COLOR: '#fff',
      PASS: 'a#b',
      TOKEN: 'a#b',
      FRAGMENT: 'http://h/p#frag'
    })
  })
})
