import { describe, expect, it } from 'vitest'
import { edgeSsoAccount, probeEdgeSso } from './edgeSso'

describe('edgeSso', () => {
  it('returns session when /_sso/me responds with edge-sso JSON', async () => {
    const mockFetch = (async () =>
      new Response(JSON.stringify({
        mode: 'edge-sso',
        email: 'User@Example.COM',
        name: 'User',
      }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })) as unknown as typeof fetch

    const session = await probeEdgeSso('https://bookkeeper.fhou.net', mockFetch)
    expect(session).toEqual({
      email: 'user@example.com',
      name: 'User',
      signInUrl: 'https://home.fhou.net/oauth2/start?rd=https%3A%2F%2Fbookkeeper.fhou.net%2F',
      signOutUrl: 'https://home.fhou.net/oauth2/sign_out?rd=https%3A%2F%2Fbookkeeper.fhou.net%2F',
      apiBaseUrl: 'https://bookkeeper.fhou.net/api',
    })
    expect(edgeSsoAccount(session!)).toMatchObject({
      username: 'user@example.com',
      name: 'User',
      tenantId: 'edge-sso',
    })
  })

  it('returns null when /_sso/me is missing or returns HTML', async () => {
    const notFound = (async () => new Response('Not Found', { status: 404 })) as unknown as typeof fetch
    const html = (async () => new Response('<html></html>', {
      status: 200,
      headers: { 'Content-Type': 'text/html' },
    })) as unknown as typeof fetch

    expect(await probeEdgeSso('https://orange-sea.azurestaticapps.net', notFound)).toBeNull()
    expect(await probeEdgeSso('https://orange-sea.azurestaticapps.net', html)).toBeNull()
  })
})
