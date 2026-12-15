import { describe, expect, test } from 'bun:test'
import {
  isSafeUrl,
  normalizePlainText,
  normalizeSafeUrl,
  tokenizePlainText,
} from '@/shared/sanitize'

describe('normalizePlainText', () => {
  test('normalises line endings and strips BOM/NUL without trimming content', () => {
    const input = '\uFEFF  hello\u0000\r\nworld\rnext  '
    expect(normalizePlainText(input)).toBe('  hello\nworld\nnext  ')
  })

  test('is idempotent', () => {
    const once = normalizePlainText('a\r\nb\u0000c')
    expect(normalizePlainText(once)).toBe(once)
  })
})

describe('normalizeSafeUrl / isSafeUrl', () => {
  test('accepts only absolute http and https URLs', () => {
    expect(normalizeSafeUrl('https://example.com/path?q=1#top')).toBe(
      'https://example.com/path?q=1#top',
    )
    expect(normalizeSafeUrl('  http://example.com  ')).toBe('http://example.com/')
    expect(isSafeUrl('HTTPS://EXAMPLE.COM')).toBe(true)
  })

  test.each([
    'javascript:alert(1)',
    'JavaScript:alert(1)',
    'data:text/html,<script>alert(1)</script>',
    'vbscript:msgbox(1)',
    'file:///etc/passwd',
    '//example.com/protocol-relative',
    '/relative/path',
    'mailto:user@example.com',
    'ftp://example.com/file',
    'https://exa\u0000mple.com',
    'https://exa\nmple.com',
    '',
    '   ',
    'not a url',
  ])('rejects %p', (unsafe) => {
    expect(normalizeSafeUrl(unsafe)).toBeNull()
    expect(isSafeUrl(unsafe)).toBe(false)
  })
})

describe('tokenizePlainText', () => {
  test('detects safe links and leaves every other character untouched', () => {
    const tokens = tokenizePlainText('Docs: https://example.com/a?b=1. Plain javascript:alert(1) stays.')
    expect(tokens).toEqual([
      { type: 'text', text: 'Docs: ' },
      { type: 'link', text: 'https://example.com/a?b=1', href: 'https://example.com/a?b=1' },
      { type: 'text', text: '. Plain javascript:alert(1) stays.' },
    ])
  })

  test('keeps trailing punctuation and an unmatched closing bracket as plain text', () => {
    const input = 'See https://example.com/x_(y) and (https://example.com/z)).'
    const tokens = tokenizePlainText(input)
    const links = tokens.filter((token) => token.type === 'link')
    expect(links.map((token) => token.text)).toEqual([
      'https://example.com/x_(y)',
      'https://example.com/z',
    ])
    expect(tokens.map((token) => token.text).join('')).toBe(input)
  })

  test('never turns unsafe schemes into links, even if they contain http later', () => {
    const input = 'javascript:alert("https://example.com") data:https://example.com'
    const tokens = tokenizePlainText(input)
    // The only http(s) substring is inside alert("..."), so it may be detected,
    // but the enclosing javascript:/data: prefixes never become the href.
    for (const token of tokens) {
      if (token.type === 'link') {
        expect(token.href.startsWith('http://') || token.href.startsWith('https://')).toBe(true)
      }
    }
    expect(tokens.map((token) => token.text).join('')).toBe(input)
  })

  test('round-trips every input exactly', () => {
    const samples = [
      '',
      'no links here',
      'https://example.com',
      'http://example.com/a, https://example.com/b; http://example.com/c!',
      'emoji 😀 https://example.com/😀 end',
      'https://example.com/a(b)c) https://example.com/q?x=1&y=2#h.',
      'http://localhost:3000/api/health',
    ]
    for (const sample of samples) {
      expect(tokenizePlainText(sample).map((token) => token.text).join('')).toBe(sample)
    }
  })
})
