import { assertCanManageMembers, assertCanPush } from './permissions'
import { parsePrivacySettings } from './privacy'
import type { LegacyPrivacySettings, PrivacySettings, PrivacySettingsUpdate } from './privacy'
import type { CategoryDraft, FamilyInvitation, FamilyLedger, FamilyMember, LedgerCategory, LedgerMode, LedgerRole, Transaction } from './types'
import { parseInventoryEntry, parseInventoryHistory, parseInventoryPerson, parseInventoryRates, parseInventorySnapshot, parseInventoryUnlock, parseStockQuote } from './inventory/validation'
import type { InventoryEntryDraft, InventoryPerson, StockMarket } from './inventory/types'
import { normalizeInventoryNote } from './inventory/notes'
import { isTransactionRateDate, parseTransactionForeignAmount, parseTransactionRates } from './transactionCurrency'
import { normalizeDisplayName, parseAccountProfile } from './profile'
import { parseAiAccess, parseAiCategoryMatching, parseAiOcrResult, parseBatchPushResult, validateAiCategorySources } from './ai/validation'
import type { AiImagePayload, AiSourceCategory, AiUploadProgress } from './ai/types'
import { uploadAiJson } from './ai/upload'
import { getAuthSnapshot, notifyApiUnauthorized } from './auth'
import { parseProjectBinding, parseProjectIds, parseProjectList, parseProjectScope, parseProjectStats } from './projects/validation'
import type { ProjectConfiguration, ProjectCreate } from './projects/types'

export class ApiError extends Error {
  readonly status: number

  constructor(message: string, status: number) {
    super(message)
    this.name = 'ApiError'
    this.status = status
  }
}

async function retryReadonlyRequest<T>(operation: () => Promise<T>, signal: AbortSignal | null | undefined, isCurrent: () => boolean): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    if (signal?.aborted || !isCurrent()) throw new DOMException('请求已取消', 'AbortError')
    try {
      const result = await operation()
      if (signal?.aborted || !isCurrent()) throw new DOMException('请求已取消', 'AbortError')
      return result
    } catch (reason) {
      if (!(reason instanceof TypeError)) throw reason
      if (signal?.aborted || !isCurrent()) throw new DOMException('请求已取消', 'AbortError')
      if (attempt > 0) throw new ApiError('网络连接暂时中断，自动重试后仍未恢复，请稍后重试。', 0)
      console.warn('读取请求的网络连接中断，正在进行一次重试。')
      await new Promise<void>((resolve, reject) => {
        const cancel = () => {
          clearTimeout(timer)
          signal?.removeEventListener('abort', cancel)
          reject(new DOMException('请求已取消', 'AbortError'))
        }
        const timer = setTimeout(() => { signal?.removeEventListener('abort', cancel); resolve() }, 250)
        signal?.addEventListener('abort', cancel, { once: true })
        if (signal?.aborted) cancel()
      })
    }
  }
}

type TokenProvider = () => Promise<string>
type RoleProvider = () => LedgerRole | undefined
export interface PullResult {
  transactions: Transaction[]
  cursor: number
}

function transactionWritePayload(transaction: Transaction) {
  const {
    recordedByUserId: _recordedByUserId,
    recordedByDisplayName: _recordedByDisplayName,
    recordedByEmail: _recordedByEmail,
    ...payload
  } = transaction
  if (payload.foreignAmount !== undefined) {
    return { ...payload, foreignAmount: parseTransactionForeignAmount(payload.foreignAmount, payload.amount) }
  }
  return payload
}

export interface LedgerParticipant {
  userId: string
  email: string
  displayName?: string
  role: 'OWNER' | 'EDITOR' | 'VIEWER'
}

export class BookkeeperApi {
  private readonly baseUrl: string
  private readonly tokenProvider: TokenProvider
  private roleProvider: RoleProvider

  constructor(
    baseUrl: string,
    tokenProvider: TokenProvider,
    roleProvider: RoleProvider = () => undefined,
  ) {
    this.baseUrl = baseUrl
    this.tokenProvider = tokenProvider
    this.roleProvider = roleProvider
  }

  setRole(role: LedgerRole | undefined) {
    this.roleProvider = () => role
  }

  private url(path: string, ledgerId?: string | null) {
    const url = new URL(`${this.baseUrl.replace(/\/+$/, '')}/${path.replace(/^\/+/, '')}`)
    if (ledgerId) url.searchParams.set('ledgerId', ledgerId)
    return url.toString()
  }

  private async request<T>(
    path: string, init?: RequestInit, ledgerId?: string | null, acceptedStatuses: readonly number[] = [],
    onUploadProgress?: (progress: AiUploadProgress) => void,
  ): Promise<T> {
    if (init?.signal?.aborted) throw new DOMException('请求已取消', 'AbortError')
    const authentication = getAuthSnapshot()
    onUploadProgress?.({ phase: 'authorizing' })
    const token = await this.tokenProvider()
    if (init?.signal?.aborted) throw new DOMException('请求已取消', 'AbortError')
    const activeAuthentication = getAuthSnapshot()
    const request: RequestInit = {
      ...init,
      headers: {
        Accept: 'application/json',
        Authorization: `Bearer ${token}`,
        ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
        ...init?.headers,
      },
    }
    const url = this.url(path, ledgerId)
    const perform = async (): Promise<T> => {
      const response = onUploadProgress ? await uploadAiJson(url, request, onUploadProgress) : await fetch(url, request)
      if (response.status === 401) notifyApiUnauthorized(authentication)
      if (!response.ok && !acceptedStatuses.includes(response.status)) {
        let detail = ''
        try {
          const body = await response.json() as { message?: string; error?: string }
          detail = body.message || body.error || ''
        } catch {
          detail = await response.text().catch(() => '')
        }
        throw new ApiError(detail || `请求失败 (${response.status})`, response.status)
      }
      if (response.status === 204) return undefined as T
      return response.json() as Promise<T>
    }
    return !onUploadProgress && (init?.method ?? 'GET').toUpperCase() === 'GET'
      ? retryReadonlyRequest(perform, init?.signal, () => getAuthSnapshot() === activeAuthentication)
      : perform()
  }

  async pull(ledgerId?: string | null, cursor = 0, signal?: AbortSignal): Promise<PullResult> {
    const items = new Map<string, Transaction>()
    let nextCursor = cursor
    for (let page = 0; page < 200; page++) {
      const response = await this.request<{
        transactions?: Transaction[]; cursor?: number; nextCursor?: number; hasMore?: boolean
      } | Transaction[]>(`sync/pull?cursor=${encodeURIComponent(nextCursor)}&limit=500`, { signal, cache: 'no-store' }, ledgerId)
      if (signal?.aborted) throw new DOMException('请求已取消', 'AbortError')
      const transactions = Array.isArray(response) ? response : response.transactions ?? []
      for (const item of transactions) {
        const existing = items.get(item.syncId)
        if (!existing || item.serverVersion >= existing.serverVersion) {
          items.set(item.syncId, {
            ...item, projectIds: parseProjectIds(item.projectIds),
            ...(item.foreignAmount === undefined ? {} : { foreignAmount: parseTransactionForeignAmount(item.foreignAmount, item.amount) }),
          })
        }
      }
      if (Array.isArray(response)) return { transactions: [...items.values()], cursor: nextCursor }
      const receivedCursor = response.nextCursor ?? response.cursor ?? nextCursor
      if (!Number.isSafeInteger(receivedCursor) || receivedCursor < nextCursor) throw new Error('账本同步游标无效，请重新读取')
      if (!response.hasMore) return { transactions: [...items.values()], cursor: receivedCursor }
      if (receivedCursor <= nextCursor || !transactions.length) throw new Error('账本分页未能继续，未将不完整数据作为完整账本返回')
      nextCursor = receivedCursor
    }
    throw new Error('账本同步分页过多，未能完成读取，请稍后重试')
  }

  async push(transactions: Transaction[], ledgerId?: string | null): Promise<void> {
    assertCanPush(this.roleProvider())
    await this.request('sync/push', {
      method: 'POST', body: JSON.stringify({ transactions: transactions.map(transactionWritePayload) }),
    }, ledgerId)
  }

  async pushBatch(transactions: Transaction[], ledgerId: string, signal?: AbortSignal, recordedByUserId?: string | null) {
    assertCanPush(this.roleProvider())
    if (!ledgerId || transactions.length < 1 || transactions.length > 200 ||
      new Set(transactions.map((item) => item.syncId)).size !== transactions.length) {
      throw new Error('批量保存需要明确账本和 1 至 200 条不同编号的记录')
    }
    const payload = {
      transactions: transactions.map(transactionWritePayload),
      ...(recordedByUserId ? { recordedByUserId } : {}),
    }
    const result = await this.request<unknown>('sync/push', {
      method: 'POST', signal, body: JSON.stringify(payload),
    }, ledgerId, [409])
    return parseBatchPushResult(result, transactions.map((item) => item.syncId))
  }

  async getLedgerParticipants(ledgerId: string, signal?: AbortSignal): Promise<LedgerParticipant[]> {
    const result = await this.request<{ participants?: LedgerParticipant[] }>('family/participants', { cache: 'no-store', signal }, ledgerId)
    return Array.isArray(result?.participants) ? result.participants : []
  }

  async getAiAccess(ledgerId: string, signal?: AbortSignal) {
    return parseAiAccess(await this.request<unknown>('ai/access', { cache: 'no-store', signal }, ledgerId), ledgerId)
  }

  async matchAiCategories(ledgerId: string, requestId: string, sourceCategories: readonly AiSourceCategory[], signal?: AbortSignal) {
    assertCanPush(this.roleProvider())
    const sources = validateAiCategorySources(sourceCategories)
    const result = await this.request<unknown>('ai/categories/match', {
      method: 'POST', cache: 'no-store', signal, body: JSON.stringify({ requestId, sourceCategories: sources }),
    }, ledgerId)
    return parseAiCategoryMatching(result, ledgerId, requestId, sources)
  }

  async getProjects(ledgerId: string, signal?: AbortSignal) {
    return parseProjectList(await this.request<unknown>('projects', { cache: 'no-store', signal }, ledgerId), ledgerId)
  }

  async createProject(input: ProjectCreate, signal?: AbortSignal) {
    return parseProjectScope(await this.request<unknown>('projects', {
      method: 'POST', cache: 'no-store', signal, body: JSON.stringify(input),
    }))
  }

  async getProjectScope(projectId: string, signal?: AbortSignal) {
    return parseProjectScope(await this.request<unknown>(`projects/${encodeURIComponent(projectId)}/scope`, {
      cache: 'no-store', signal,
    }), projectId)
  }

  async updateProjectBinding(projectId: string, ledgerId: string, version: number, input: ProjectConfiguration, signal?: AbortSignal) {
    const saved = parseProjectBinding(await this.request<unknown>(
      `projects/${encodeURIComponent(projectId)}/ledgers/${encodeURIComponent(ledgerId)}`, {
        method: 'PUT', cache: 'no-store', signal, body: JSON.stringify({ version, ...input }),
      },
    ), ledgerId, projectId)
    if (saved.enabled !== input.enabled || saved.startDate !== input.startDate || saved.endDate !== input.endDate) {
      throw new Error('项目配置保存结果与提交内容不一致，请重新读取核对')
    }
    return saved
  }

  async getProjectStats(projectId: string, ledgerId?: string, signal?: AbortSignal) {
    return parseProjectStats(await this.request<unknown>(`projects/${encodeURIComponent(projectId)}/stats`, {
      cache: 'no-store', signal,
    }, ledgerId), projectId, ledgerId)
  }

  async extractAiImage(
    ledgerId: string, requestId: string, image: AiImagePayload, clientDate: string,
    maxItems: number, signal?: AbortSignal, onProgress?: (progress: AiUploadProgress) => void,
  ) {
    assertCanPush(this.roleProvider())
    const result = await this.request<unknown>('ai/ocr/extract', {
      method: 'POST', cache: 'no-store', signal,
      body: JSON.stringify({ requestId, image, clientDate }),
    }, ledgerId, [], onProgress)
    return parseAiOcrResult(result, ledgerId, requestId, maxItems)
  }

  async getCategories(ledgerId: string, signal?: AbortSignal): Promise<LedgerCategory[]> {
    const result = await this.request<{ categories: LedgerCategory[] }>('categories', { cache: 'no-store', signal }, ledgerId)
    return result.categories
  }

  async getTransactionRates(ledgerId: string, date: string, signal?: AbortSignal) {
    if (!ledgerId || !isTransactionRateDate(date)) throw new Error('请选择账本和有效的交易日期')
    const result = await this.request<unknown>(`transactions/fx?date=${encodeURIComponent(date)}`, {
      cache: 'no-store', signal,
    }, ledgerId)
    return parseTransactionRates(result, date)
  }

  async createCategory(category: CategoryDraft, ledgerId: string): Promise<LedgerCategory> {
    assertCanPush(this.roleProvider())
    const result = await this.request<{ category: LedgerCategory }>(
      'categories',
      { method: 'POST', body: JSON.stringify(category) },
      ledgerId,
    )
    return result.category
  }

  async getPrivacySettings(): Promise<PrivacySettings> {
    return parsePrivacySettings(await this.request<unknown>('privacy/settings', { cache: 'no-store' }))
  }

  async getAccountProfile(signal?: AbortSignal) {
    return parseAccountProfile(await this.request<unknown>('profile', { cache: 'no-store', signal }))
  }

  async updateAccountProfile(displayName: string | null, version: number, signal?: AbortSignal) {
    const profile = parseAccountProfile(await this.request<unknown>('profile', {
      method: 'PATCH', cache: 'no-store', signal, body: JSON.stringify({ displayName, version }),
    }))
    if (!profile.initialized || profile.version <= version
      || profile.displayName !== (displayName === null ? null : normalizeDisplayName(displayName))) {
      throw new Error('云端名称保存结果无效，请重新读取资料确认')
    }
    return profile
  }

  async migrateAccountProfile(displayName: string, signal?: AbortSignal) {
    const profile = parseAccountProfile(await this.request<unknown>('profile/migrate', {
      method: 'POST', cache: 'no-store', signal, body: JSON.stringify({ displayName }),
    }))
    if (!profile.initialized) throw new Error('云端名称迁移未完成，请重试')
    return profile
  }

  async updatePrivacySettings(settings: PrivacySettingsUpdate): Promise<PrivacySettings> {
    return parsePrivacySettings(await this.request<unknown>('privacy/settings', { method: 'PATCH', body: JSON.stringify(settings) }))
  }

  async migratePrivacySettings(settings: LegacyPrivacySettings): Promise<PrivacySettings> {
    return parsePrivacySettings(await this.request<unknown>('privacy/migrate', { method: 'POST', body: JSON.stringify(settings) }))
  }

  async verifyPrivacyPasscode(passcode: string, version: number) {
    const result = await this.request<{ verified: boolean; version: number }>(
      'privacy/verify',
      { method: 'POST', body: JSON.stringify({ passcode, version }) },
    )
    if (result.verified !== true || result.version !== version) {
      throw new Error('口令设置已变化，请刷新后重试')
    }
    return result
  }

  async unlockInventory(passcode: string, version: number) {
    const result = await this.request<unknown>('inventory/unlock', {
      method: 'POST', cache: 'no-store', body: JSON.stringify({ passcode, version }),
    })
    return parseInventoryUnlock(result, version)
  }

  async extendInventory(grant: string, version: number, minutes: 5 | 10, signal?: AbortSignal) {
    const result = await this.request<unknown>('inventory/extend', {
      method: 'POST', headers: this.inventoryHeaders(grant), cache: 'no-store', signal,
      body: JSON.stringify({ version, minutes }),
    })
    const renewed = parseInventoryUnlock(result, version)
    if (renewed.grant.token === grant) throw new Error('隐私授权未更新，请重试')
    return renewed
  }

  private inventoryHeaders(grant: string) {
    if (!/^[A-Za-z0-9_-]{43}$/.test(grant)) throw new ApiError('盘点已锁定，请重新验证口令', 423)
    return { 'X-Inventory-Grant': grant }
  }

  private assertInventoryWrite() {
    const role = this.roleProvider()
    if (role !== 'OWNER' && role !== 'EDITOR') throw new ApiError('你只有查看权限', 403)
  }

  async getInventory(ledgerId: string, month: string, grant: string, signal?: AbortSignal) {
    const headers = this.inventoryHeaders(grant)
    const result = await this.request<unknown>(
      `inventory?month=${encodeURIComponent(month)}`, { headers, cache: 'no-store', signal }, ledgerId,
    )
    return parseInventorySnapshot(result, ledgerId, month)
  }

  async saveInventoryEntry(
    ledgerId: string, month: string, id: string, expectedRevision: number,
    entry: InventoryEntryDraft, grant: string, signal?: AbortSignal,
  ) {
    this.assertInventoryWrite()
    const headers = this.inventoryHeaders(grant)
    const note = normalizeInventoryNote(entry.note)
    const result = await this.request<{ entry: unknown }>(`inventory/entries/${encodeURIComponent(id)}`, {
      method: 'PUT', headers, cache: 'no-store', signal,
      body: JSON.stringify({
        month, expectedRevision, personId: entry.personId, name: entry.name,
        channelType: entry.channelType, channelName: entry.channelName,
        assetClass: entry.assetClass, lendingDirection: entry.lendingDirection, currency: entry.currency,
        balance: entry.balance, insurance: entry.insurance, note,
        position: entry.position ? { market: entry.position.market, symbol: entry.position.symbol, shares: entry.position.shares } : null,
      }),
    }, ledgerId)
    const saved = parseInventoryEntry(result.entry, month)
    if (saved.note !== note) throw new Error('备注未得到服务端确认，请刷新盘点后重试')
    if (saved.lendingDirection !== entry.lendingDirection) throw new Error('拆借类型未得到服务端确认，请刷新盘点后重试')
    return saved
  }

  async removeInventoryEntry(
    ledgerId: string, month: string, id: string, expectedRevision: number,
    grant: string, signal?: AbortSignal,
  ) {
    this.assertInventoryWrite()
    const result = await this.request<{ removed: boolean }>(`inventory/entries/${encodeURIComponent(id)}`, {
      method: 'DELETE', headers: this.inventoryHeaders(grant), cache: 'no-store', signal,
      body: JSON.stringify({ month, expectedRevision }),
    }, ledgerId)
    if (result.removed !== true) throw new Error('盘点移除结果无效，请刷新确认')
  }

  async confirmInventoryEntry(
    ledgerId: string, month: string, id: string, expectedRevision: number, grant: string, signal?: AbortSignal,
  ) {
    this.assertInventoryWrite()
    const result = await this.request<{ entry: unknown }>(`inventory/entries/${encodeURIComponent(id)}/confirm`, {
      method: 'POST', headers: this.inventoryHeaders(grant), cache: 'no-store', signal,
      body: JSON.stringify({ month, expectedRevision }),
    }, ledgerId)
    return parseInventoryEntry(result.entry, month)
  }

  async getStockQuote(
    ledgerId: string, month: string, market: StockMarket, symbol: string, grant: string, signal?: AbortSignal,
  ) {
    const result = await this.request<unknown>(
      `inventory/stock-quote?month=${encodeURIComponent(month)}&market=${encodeURIComponent(market)}&symbol=${encodeURIComponent(symbol)}`,
      { headers: this.inventoryHeaders(grant), cache: 'no-store', signal }, ledgerId,
    )
    return parseStockQuote(result, { month, market, symbol })
  }

  async getInventoryHistory(ledgerId: string, month: string, grant: string, signal?: AbortSignal) {
    const result = await this.request<unknown>(`inventory/history?month=${encodeURIComponent(month)}&groupBy=CHANNEL`, {
      headers: this.inventoryHeaders(grant), cache: 'no-store', signal,
    }, ledgerId)
    return parseInventoryHistory(result, ledgerId, month)
  }

  async createInventoryPerson(ledgerId: string, name: string, grant: string, signal?: AbortSignal) {
    assertCanManageMembers(this.roleProvider())
    const result = await this.request<{ person: unknown }>('inventory/people', {
      method: 'POST', headers: this.inventoryHeaders(grant), cache: 'no-store', signal,
      body: JSON.stringify({ name: name.trim().replace(/\s+/g, ' ') }),
    }, ledgerId)
    const person = parseInventoryPerson(result.person)
    if (person.kind !== 'PROFILE') throw new Error('盘点成员响应无效，未创建登录成员')
    return person
  }

  async updateInventoryPerson(
    ledgerId: string, person: InventoryPerson, name: string, active: boolean,
    grant: string, signal?: AbortSignal,
  ) {
    assertCanManageMembers(this.roleProvider())
    if (person.kind !== 'PROFILE' || person.version === null) throw new Error('这里只能修改盘点专用成员')
    const result = await this.request<{ person: unknown }>(
      `inventory/people/${encodeURIComponent(person.id.slice('profile:'.length))}`, {
        method: 'PATCH', headers: this.inventoryHeaders(grant), cache: 'no-store', signal,
        body: JSON.stringify({ name: name.trim().replace(/\s+/g, ' '), active, version: person.version }),
      }, ledgerId,
    )
    return parseInventoryPerson(result.person)
  }

  async getInventoryRates(ledgerId: string, month: string, grant: string, signal?: AbortSignal) {
    const result = await this.request<unknown>(`inventory/fx?month=${encodeURIComponent(month)}`, {
      headers: this.inventoryHeaders(grant), cache: 'no-store', signal,
    }, ledgerId)
    return parseInventoryRates(result, month)
  }

  getLedgers(signal?: AbortSignal) {
    return this.request<{ ledgers: FamilyLedger[]; invitations: FamilyInvitation[] }>('family/ledgers', { cache: 'no-store', signal })
  }

  createLedger(name: string, mode: LedgerMode) {
    return this.request<{ id: string; name: string; mode: LedgerMode }>(
      'family/ledgers',
      {
        method: 'POST',
        body: JSON.stringify({ name: name.trim(), mode }),
      },
    )
  }

  deleteLedger(ledgerId: string) {
    return this.request<{ action: 'DELETED' | 'LEFT' }>(
      `family/ledgers/${encodeURIComponent(ledgerId)}`,
      { method: 'DELETE' },
    )
  }

  async getMembers(ledgerId?: string | null): Promise<FamilyMember[]> {
    const response = await this.request<{ members?: FamilyMember[] } | FamilyMember[]>('family/members', undefined, ledgerId)
    return Array.isArray(response) ? response : response.members ?? []
  }

  async inviteMember(email: string, role: Exclude<LedgerRole, 'OWNER'>, ledgerId?: string | null) {
    assertCanManageMembers(this.roleProvider())
    return this.request('family/invitations', { method: 'POST', body: JSON.stringify({ email, role }) }, ledgerId)
  }

  acceptInvitation(id: string) {
    return this.request(`family/invitations/${encodeURIComponent(id)}/accept`, { method: 'POST' })
  }

  async updateLedgerSettings(mode: LedgerMode, name?: string, ledgerId?: string | null) {
    assertCanManageMembers(this.roleProvider())
    return this.request(
      'family/settings',
      { method: 'PATCH', body: JSON.stringify({ mode, ...(name?.trim() ? { name: name.trim() } : {}) }) },
      ledgerId,
    )
  }

  async updateMember(memberId: string, role: Exclude<LedgerRole, 'OWNER'>, ledgerId?: string | null) {
    assertCanManageMembers(this.roleProvider())
    return this.request(`family/members/${encodeURIComponent(memberId)}`, { method: 'PATCH', body: JSON.stringify({ role }) }, ledgerId)
  }

  async removeMember(memberId: string, ledgerId?: string | null) {
    assertCanManageMembers(this.roleProvider())
    return this.request(`family/members/${encodeURIComponent(memberId)}`, { method: 'DELETE' }, ledgerId)
  }
}
