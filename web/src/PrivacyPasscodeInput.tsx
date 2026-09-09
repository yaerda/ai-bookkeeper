import type { InputHTMLAttributes } from 'react'

type Props = Omit<InputHTMLAttributes<HTMLInputElement>, 'type' | 'autoComplete' | 'name'> & {
  purpose: 'verify' | 'current' | 'new' | 'confirmation'
}

export function PrivacyPasscodeInput({ purpose, ...props }: Props) {
  // Mark the app's secondary verification code as non-login data without exposing its text.
  return <input {...props} type="password" name={`privacy-${purpose}-code`} autoComplete="one-time-code"
    autoCapitalize="none" spellCheck={false} data-form-type="other" data-lpignore="true" data-1p-ignore="true" />
}
