import { describe, expect, it } from 'vitest'
import { AI_CATEGORY_MATCHING_ENABLED } from './features'

describe('statement release scope', () => {
  it('keeps optional AI category matching disabled for the non-AI release', () => {
    expect(AI_CATEGORY_MATCHING_ENABLED).toBe(false)
  })
})
