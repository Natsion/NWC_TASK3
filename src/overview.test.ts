import { describe, expect, it } from 'vitest'
import { issueRows } from './Overview'
import { pid, pretty, show } from './ui'

describe('quality reporting', () => {
  it('includes newly found problems, resolved categories and original counts', () => {
    const found = { Duplicates: 5, Formatting: 10, 'Missing beds or baths': 3 }
    const remaining = { Duplicates: 2, 'Suspicious price': 1 }
    expect(issueRows({ found, remaining })).toEqual([
      { name: 'Formatting', detected: 10, remaining: 0 },
      { name: 'Duplicates', detected: 5, remaining: 2 },
      { name: 'Missing beds / baths', detected: 3, remaining: 0 },
      { name: 'Suspicious price', detected: 0, remaining: 1 },
    ])
    expect(Object.keys(found)).toHaveLength(3)
  })
  it('does not create issues for files that have none', () => {
    expect(issueRows({ found: {}, remaining: {} })).toEqual([])
  })
  it('distinguishes missing, zero, and ZIP strings', () => {
    expect(show(null)).toBe('—')
    expect(show(0)).toBe('0')
    expect(show('01234')).toBe('01234')
    expect(pretty('zip_code')).toBe('ZIP code')
  })
  it('keeps the entire internal identifier', () => {
    expect(pid(8)).toBe('PROP-0008')
    expect(pid(10200)).toBe('PROP-10200')
  })
})
