const STORAGE_PREFIX = 'ai-bookkeeper:profile:'

export interface AccountProfile {
  initialized: boolean
  displayName: string | null
  version: number
}

export interface AccountProfileApi {
  getAccountProfile(signal?: AbortSignal): Promise<AccountProfile>
  migrateAccountProfile(displayName: string, signal?: AbortSignal): Promise<AccountProfile>
  updateAccountProfile(displayName: string | null, version: number, signal?: AbortSignal): Promise<AccountProfile>
}

export const DEFAULT_ACCOUNT_LABEL = '我的账号'

export function accountDisplayLabel(profile: AccountProfile | null, loginName: string | undefined, email: string) {
  if (profile?.displayName) return profile.displayName
  const name = normalizeDisplayName(loginName ?? '')
  return name && name.toLowerCase() !== email.trim().toLowerCase() ? name : DEFAULT_ACCOUNT_LABEL
}

export function normalizeDisplayName(value: string) {
  return value.trim().replace(/\s+/g, ' ')
}

export function validateDisplayName(value: string) {
  const normalized = normalizeDisplayName(value)
  return normalized.length >= 1 && normalized.length <= 50 && !/[\u0000\uD800-\uDFFF]/u.test(normalized)
}

export function parseAccountProfile(value: unknown): AccountProfile {
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || !('initialized' in value) || typeof value.initialized !== 'boolean'
    || !('displayName' in value)
    || (value.displayName !== null && (typeof value.displayName !== 'string'
      || !validateDisplayName(value.displayName)
      || normalizeDisplayName(value.displayName) !== value.displayName))
    || !('version' in value) || typeof value.version !== 'number'
    || !Number.isSafeInteger(value.version) || value.version < 0
    || (value.initialized ? value.version === 0 : value.version !== 0 || value.displayName !== null)) {
    throw new Error('账号资料响应无效，请稍后重试')
  }
  return { initialized: value.initialized, displayName: value.displayName, version: value.version }
}

export function profileErrorMessage(reason: unknown) {
  if (reason && typeof reason === 'object' && 'status' in reason) {
    if (reason.status === 401) return '登录需要更新，请选择“继续登录”恢复，无需先退出'
    if (reason.status === 409) return '名称已在其他设备更改，请重新读取云端名称后再修改'
    if (typeof reason.status === 'number' && reason.status >= 500) return '云端资料暂时不可用，请稍后重试'
  }
  return reason instanceof Error ? reason.message : '云端名称操作失败，请重试'
}

export function isProfileAbort(reason: unknown) {
  return reason instanceof DOMException && reason.name === 'AbortError'
}

export function loadLegacyDisplayName(accountId: string) {
  try {
    const value = localStorage.getItem(`${STORAGE_PREFIX}${accountId}`)
    if (value && !validateDisplayName(value)) {
      console.warn('旧版本机名称格式无效，将以账号云端资料为准。')
      return null
    }
    return value ? normalizeDisplayName(value) : null
  } catch (error) {
    if (!(error instanceof DOMException)) throw error
    console.warn('无法读取旧版本机名称，将以账号云端资料为准。')
    return null
  }
}

export function clearLegacyDisplayName(accountId: string) {
  try {
    localStorage.removeItem(`${STORAGE_PREFIX}${accountId}`)
  } catch (error) {
    if (!(error instanceof DOMException)) throw error
    console.warn('无法清理旧版本机名称；账号云端资料仍然优先。')
  }
}

export async function loadAccountProfile(
  api: AccountProfileApi, accountId: string, signal?: AbortSignal,
): Promise<AccountProfile> {
  signal?.throwIfAborted()
  let profile = parseAccountProfile(await api.getAccountProfile(signal))
  signal?.throwIfAborted()
  if (!profile.initialized) {
    const legacy = loadLegacyDisplayName(accountId)
    if (legacy) {
      profile = parseAccountProfile(await api.migrateAccountProfile(legacy, signal))
      if (!profile.initialized) throw new Error('云端名称迁移未完成，请重试')
    }
  }
  signal?.throwIfAborted()
  if (profile.initialized) clearLegacyDisplayName(accountId)
  return profile
}
