import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { InventoryHeaderControls } from './InventoryHeaderControls'
import { InventoryHeaderContext } from './inventoryHeader'

describe('inventory header control placement', () => {
  it('retains a standalone toolbar outside an inventory dialog', () => {
    const html = renderToStaticMarkup(<InventoryHeaderControls
      navigation={<button>月份导航</button>} actions={<button>新增资产</button>} />)
    expect(html).toBe('<div class="inventory-toolbar"><button>月份导航</button><button>新增资产</button></div>')
  })

  it('does not briefly duplicate controls in the body while header targets are mounting', () => {
    const html = renderToStaticMarkup(<InventoryHeaderContext.Provider value={{ navigation: null, actions: null }}>
      <InventoryHeaderControls navigation={<button>月份导航</button>} actions={<button>新增资产</button>} />
    </InventoryHeaderContext.Provider>)
    expect(html).toBe('')
  })
})
