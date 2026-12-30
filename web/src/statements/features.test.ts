import { describe, expect, it } from 'vitest'
import { AI_CATEGORY_MATCHING_ENABLED } from './features'

describe('statement release scope', () => {
  it('enables AI category matching for unmatched statement categories', () => {
    expect(AI_CATEGORY_MATCHING_ENABLED).toBe(true)
  })
})
