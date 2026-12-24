export function InventoryTrendLoadingState() {
  return <div className="inventory-trend-placeholder" role="status" aria-label="正在加载资产趋势" aria-busy="true">
    <span>正在读取月度快照…</span>
    <div className="inventory-skeleton inventory-skeleton-plot" aria-hidden="true" />
  </div>
}

export function InventoryLoadingState({ withToolbar = true }: { withToolbar?: boolean }) {
  return <div className="inventory-loading-state" role="status" aria-label="正在加载月度盘点" aria-busy="true">
    <p className="inventory-loading-label">正在准备盘点数据…</p>
    <div className="inventory-skeleton-content" aria-hidden="true">
      {withToolbar && <InventoryHeaderControls className="inventory-loading-toolbar"
        navigation={<span className="inventory-skeleton inventory-header-skeleton-navigation" aria-hidden="true" />}
        actions={<span className="inventory-skeleton inventory-header-skeleton-actions" aria-hidden="true" />} />}
      <div className="inventory-filters inventory-loading-filters">
        {Array.from({ length: 3 }, (_, index) => <div className="inventory-skeleton-field" key={index}>
          <span className="inventory-skeleton inventory-skeleton-label" />
          <span className="inventory-skeleton inventory-skeleton-control" />
        </div>)}
      </div>
      <div className="inventory-skeleton-summary">
        <span className="inventory-skeleton inventory-skeleton-label" />
        <span className="inventory-skeleton inventory-skeleton-amount" />
      </div>
      <div className="inventory-skeleton-chart">
        <span className="inventory-skeleton inventory-skeleton-label" />
        <div className="inventory-skeleton inventory-skeleton-plot" />
      </div>
      <div className="inventory-loading-entries">
        <span className="inventory-skeleton" /><span className="inventory-skeleton" />
      </div>
    </div>
  </div>
}
import { InventoryHeaderControls } from './InventoryHeaderControls'
