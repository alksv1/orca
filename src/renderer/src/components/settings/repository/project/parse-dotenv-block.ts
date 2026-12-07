export const PROJECT_ENV_NAME_RE = /^[A-Z_][A-Z0-9_]{0,127}$/

export type ParsedDotenvBlock = {
  entries: [string, string][]
  skippedCount: number
}

const DOUBLE_QUOTE_ESCAPES: Record<string, string> = {
  '\\': '\\',
  '"': '"',
  n: '\n',
  r: '\r',
  t: '\t'
}

function isCommentTail(rest: string): boolean {
  const tail = rest.trim()
  return tail === '' || tail.startsWith('#')
}

function readQuoted(raw: string, quote: string): string | null {
  let value = ''
  for (let index = 1; index < raw.length; index += 1) {
    const char = raw[index]
    if (quote === '"' && char === '\\') {
      const next = raw[index + 1]
      if (next === undefined) {
        return null
      }
      value += DOUBLE_QUOTE_ESCAPES[next] ?? `\\${next}`
      index += 1
      continue
    }
    if (char === quote) {
      return isCommentTail(raw.slice(index + 1)) ? value : null
    }
    value += char
  }
  return null
}

/** Unquoted `#` starts a comment only at the value start or after whitespace, so URL fragments survive. */
function stripUnquotedComment(raw: string): string {
  for (let index = 0; index < raw.length; index += 1) {
    if (raw[index] === '#' && (index === 0 || /\s/.test(raw[index - 1]))) {
      return raw.slice(0, index)
    }
  }
  return raw
}

function unquoteDotenvValue(raw: string): string {
  const trimmed = raw.trim()
  const quote = trimmed[0]
  if (quote === '"' || quote === "'") {
    const quoted = readQuoted(trimmed, quote)
    if (quoted !== null) {
      return quoted
    }
  }
  return stripUnquotedComment(trimmed).trimEnd()
}

/** Parses KEY=VALUE lines from pasted or imported .env content. */
export function parseDotenvBlock(text: string): ParsedDotenvBlock {
  const map = new Map<string, string>()
  let skippedCount = 0

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#')) {
      continue
    }
    const stripped = line.startsWith('export ') ? line.slice('export '.length).trim() : line
    const eqIndex = stripped.indexOf('=')
    if (eqIndex <= 0) {
      skippedCount += 1
      continue
    }
    const key = stripped.slice(0, eqIndex).trim().toUpperCase()
    if (!PROJECT_ENV_NAME_RE.test(key)) {
      skippedCount += 1
      continue
    }
    const value = unquoteDotenvValue(stripped.slice(eqIndex + 1))
    map.set(key, value)
  }

  return {
    entries: [...map.entries()],
    skippedCount
  }
}
