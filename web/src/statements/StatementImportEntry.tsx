import { lazy, Suspense, useState } from 'react'
import type { ComponentProps } from 'react'
import type { StatementImportDialog } from './StatementImportDialog'
import { LoadingDialog } from '../LoadingDialog'

const Dialog = lazy(() => import('./StatementImportDialog').then((module) => ({ default: module.StatementImportDialog })))

export function StatementImportEntry({ disabled = false, ...props }: Omit<ComponentProps<typeof StatementImportDialog>, 'onClose'> & {
  disabled?: boolean
}) {
  const [open, setOpen] = useState(false)
  return <>
    <button className="secondary statement-entry-button" disabled={disabled || open} aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(true)}
      title="本地解析支付宝 CSV 或微信 XLSX，核对后再保存">导入账单</button>
    {open && <Suspense fallback={<LoadingDialog title="导入账单" subtitle={props.ledgerName} maxWidth={1240} onClose={() => setOpen(false)} />}>
      <Dialog {...props} onClose={() => setOpen(false)} />
    </Suspense>}
  </>
}
