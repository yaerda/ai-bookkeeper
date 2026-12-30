import type { AccountInfo } from '@azure/msal-browser'

export interface EdgeSsoSession {
  email: string
  name?: string
  signInUrl: string
  signOutUrl: string
  apiBaseUrl: string
}

function defaultRedirectUrl(base: string, origin: string) {
  return `${base}?rd=${encodeURIComponent(`${origin}/`)}`
}

export function edgeSsoAccount(session: EdgeSsoSession): AccountInfo {
  const email = session.email.trim().toLowerCase()
  const id = `edge-sso:${email}`
  return {
    homeAccountId: id,
    localAccountId: id,
    tenantId: 'edge-sso',
    environment: 'edge-sso',
    username: email,
    name: session.name?.trim() || email,
  }
}

export async function probeEdgeSso(
  origin: string,
  fetchImpl: typeof fetch = fetch,
): Promise<EdgeSsoSession | null> {
  if (!origin || !origin.startsWith('http')) return null
  try {
    const response = await fetchImpl(`${origin.replace(/\/+$/, '')}/_sso/me`, {
      method: 'GET',
      credentials: 'same-origin',
      cache: 'no-store',
      headers: { Accept: 'application/json' },
    })
    if (!response.ok) return null
    const contentType = response.headers.get('content-type') ?? ''
    if (!contentType.toLowerCase().includes('application/json')) return null
    const body = (await response.json()) as Record<string, unknown>
    if (body.mode !== 'edge-sso' || typeof body.email !== 'string') return null
    const email = body.email.trim().toLowerCase()
    if (!email) return null
    const normalizedOrigin = origin.replace(/\/+$/, '')
    const name = typeof body.name === 'string' && body.name.trim() ? body.name.trim() : undefined
    const signInUrl = typeof body.signInUrl === 'string' && body.signInUrl.startsWith('https://')
      ? body.signInUrl
      : defaultRedirectUrl('https://home.fhou.net/oauth2/start', normalizedOrigin)
    const signOutUrl = typeof body.signOutUrl === 'string' && body.signOutUrl.startsWith('https://')
      ? body.signOutUrl
      : defaultRedirectUrl('https://home.fhou.net/oauth2/sign_out', normalizedOrigin)
    return {
      email,
      name,
      signInUrl,
      signOutUrl,
      apiBaseUrl: `${normalizedOrigin}/api`,
    }
  } catch {
    return null
  }
}
