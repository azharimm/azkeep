/**
 * Plain-text and URL sanitizers.
 * Rendering stays text-only in React (never dangerouslySetInnerHTML); these
 * helpers only decide which substrings may become clickable links.
 */

// Matching control characters is deliberate: URLs containing them are rejected.
// eslint-disable-next-line no-control-regex
const CONTROL_CHAR_RE = /[\u0000-\u001F\u007F]/
const SAFE_PROTOCOLS = new Set(['http:', 'https:'])
const URL_IN_TEXT_RE = /\bhttps?:\/\/[^\s<>"'`]+/gi
const TRAILING_PUNCTUATION_RE = /[.,;:!?]+$/
const CLOSING_BRACKETS: Record<string, string> = { ')': '(', ']': '[', '}': '{' }

export type PlainTextToken =
  | { type: 'text'; text: string }
  | { type: 'link'; text: string; href: string }

/** Normalizes line endings and removes NUL/BOM characters without trimming user content. */
export function normalizePlainText(input: string): string {
  // eslint-disable-next-line no-control-regex -- strip NUL bytes copied from rich editors
  return input.replace(/^\uFEFF/, '').replace(/\u0000/g, '').replace(/\r\n?/g, '\n')
}

/**
 * Returns a normalized absolute http(s) URL, or null for anything else.
 * Rejects javascript:, data:, vbscript:, file:, protocol-relative and malformed URLs.
 */
export function normalizeSafeUrl(raw: string): string | null {
  const candidate = raw.trim()
  if (!candidate || CONTROL_CHAR_RE.test(candidate)) return null

  try {
    const url = new URL(candidate)
    if (!SAFE_PROTOCOLS.has(url.protocol)) return null
    if (!url.hostname) return null
    return url.toString()
  } catch {
    return null
  }
}

export function isSafeUrl(raw: string): boolean {
  return normalizeSafeUrl(raw) !== null
}

function countChar(value: string, char: string): number {
  let count = 0
  for (const current of value) if (current === char) count += 1
  return count
}

function splitTrailingPunctuation(raw: string): { candidate: string; trailing: string } {
  let candidate = raw
  let trailing = ''

  const trimEnd = (count: number) => {
    trailing = candidate.slice(candidate.length - count) + trailing
    candidate = candidate.slice(0, candidate.length - count)
  }

  const punctuation = candidate.match(TRAILING_PUNCTUATION_RE)
  if (punctuation) trimEnd(punctuation[0].length)

  while (candidate.length > 0) {
    const last = candidate.at(-1) ?? ''
    const opener = CLOSING_BRACKETS[last]
    if (!opener) break
    if (countChar(candidate, last) > countChar(candidate, opener)) {
      trimEnd(1)
      const anotherPunctuation = candidate.match(TRAILING_PUNCTUATION_RE)
      if (anotherPunctuation) trimEnd(anotherPunctuation[0].length)
    } else {
      break
    }
  }

  return { candidate, trailing }
}

/**
 * Splits plain text into safe text/link tokens. Only explicit http:// or https://
 * substrings become links; every unsafe scheme stays plain text. Joining the
 * token `text` values always reproduces the original input exactly.
 */
export function tokenizePlainText(input: string): PlainTextToken[] {
  const tokens: PlainTextToken[] = []
  const pushText = (text: string) => {
    if (!text) return
    const last = tokens.at(-1)
    if (last?.type === 'text') last.text += text
    else tokens.push({ type: 'text', text })
  }

  let cursor = 0
  for (const match of input.matchAll(URL_IN_TEXT_RE)) {
    const start = match.index
    if (start === undefined) continue
    const rawMatch = match[0]
    const end = start + rawMatch.length

    if (start > cursor) pushText(input.slice(cursor, start))

    const { candidate, trailing } = splitTrailingPunctuation(rawMatch)
    const href = normalizeSafeUrl(candidate)
    if (href) {
      tokens.push({ type: 'link', text: candidate, href })
      pushText(trailing)
    } else {
      pushText(rawMatch)
    }
    cursor = end
  }

  if (cursor < input.length) pushText(input.slice(cursor))
  return tokens
}
