import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { PrivacyPasscodeInput } from './PrivacyPasscodeInput'

describe('privacy passcode browser hints', () => {
  it('keeps verification and settings inputs masked without declaring login passwords', () => {
    for (const purpose of ['verify', 'current', 'new', 'confirmation'] as const) {
      const html = renderToStaticMarkup(<PrivacyPasscodeInput purpose={purpose} value="fixture-code" onChange={() => {}} required />)
      expect(html).toContain('type="password"')
      expect(html).toContain('autoComplete="one-time-code"')
      expect(html).toContain(`name="privacy-${purpose}-code"`)
      expect(html).toContain('required=""')
      expect(html).not.toContain('current-password')
      expect(html).not.toContain('new-password')
      expect(html).toContain('data-lpignore="true"')
      expect(html).toContain('data-1p-ignore="true"')
    }
  })
})
