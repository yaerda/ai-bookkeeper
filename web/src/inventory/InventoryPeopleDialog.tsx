import { useState } from 'react'
import { DialogBackdrop } from '../DialogBackdrop'
import { inventoryErrorMessage, isAbortError } from './errors'
import type { InventoryPerson } from './types'

export function InventoryPeopleDialog({
  people, onClose, onCreate, onUpdate,
}: {
  people: InventoryPerson[]
  onClose: () => void
  onCreate: (name: string) => Promise<void>
  onUpdate: (person: InventoryPerson, name: string, active: boolean) => Promise<void>
}) {
  const [name, setName] = useState('')
  const [editing, setEditing] = useState<InventoryPerson | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const perform = async (action: () => Promise<void>) => {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      await action()
      setName('')
      setEditing(null)
    } catch (reason) {
      if (!isAbortError(reason)) setError(inventoryErrorMessage(reason))
    } finally {
      setBusy(false)
    }
  }

  return <DialogBackdrop onMouseDown={busy ? undefined : onClose}>
    <section className="modal inventory-people-dialog" role="dialog" aria-modal="true" aria-labelledby="inventory-people-title" onMouseDown={(event) => event.stopPropagation()}>
      <header className="modal-header"><div><p className="eyebrow">仅账本所有者可管理</p><h2 id="inventory-people-title">盘点成员</h2></div><button className="icon-button" disabled={busy} aria-label="关闭" onClick={onClose}>×</button></header>
      <p className="inventory-note">新增成员无需邮箱，仅作为盘点归属对象；不会创建登录账号、发送邀请或授予账本访问权限。真实家庭成员仍通过原有邀请流程管理。</p>
      <form className="inventory-person-form" onSubmit={(event) => {
        event.preventDefault()
        void perform(() => editing ? onUpdate(editing, name, editing.active) : onCreate(name))
      }}>
        <label>{editing ? '修改盘点成员名称' : '新增盘点成员'}<input required maxLength={100} value={name} disabled={busy} placeholder="例如：家人、孩子" onChange={(event) => setName(event.target.value)} /></label>
        <div className="modal-actions">
          {editing && <button type="button" className="secondary" disabled={busy} onClick={() => { setEditing(null); setName('') }}>取消修改</button>}
          <button className="primary" disabled={busy || !name.trim()}>{busy ? '处理中…' : editing ? '保存名称' : '添加盘点成员'}</button>
        </div>
      </form>
      {error && <p className="field-error" role="alert">{error}</p>}
      <div className="inventory-people-list">{people.map((person) => <div className="inventory-person-row" key={person.id}>
        <div><strong>{person.name}</strong><small>{person.kind === 'USER' ? '现有登录成员' : '盘点专用 · 无登录权限'}{person.active ? '' : ' · 已归档／历史成员'}</small></div>
        {person.kind === 'PROFILE' && <div className="inventory-row-actions">
          <button className="small-button" disabled={busy} onClick={() => { setEditing(person); setName(person.name) }}>改名</button>
          <button className="small-button" disabled={busy} onClick={() => void perform(() => onUpdate(person, person.name, !person.active))}>{person.active ? '归档' : '恢复'}</button>
        </div>}
      </div>)}</div>
    </section>
  </DialogBackdrop>
}
