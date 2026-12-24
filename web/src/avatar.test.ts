import { describe, expect, it } from 'vitest'
import { avatarInitial } from './avatar'

describe('avatar initials', () => {
  it.each([
    ['🍊示例', '🍊'],
    ['👩🏽‍💻示例', '👩🏽‍💻'],
    ['🇨🇦示例', '🇨🇦'],
    ['e\u0301xample', 'E\u0301'],
    [' alice ', 'A'],
    ['示例成员', '示'],
  ])('keeps the complete first character of %s', (name, expected) => {
    expect(avatarInitial(name)).toBe(expected)
    expect(avatarInitial(name)).not.toContain('\uFFFD')
  })

  it('uses an explicit neutral fallback for empty labels', () => {
    expect(avatarInitial('  ')).toBe('?')
    expect(avatarInitial('', '账')).toBe('账')
  })
})
