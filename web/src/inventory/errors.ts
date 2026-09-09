export function inventoryErrorMessage(reason: unknown) {
  if (reason && typeof reason === 'object' && 'status' in reason) {
    switch (reason.status) {
      case 400: return '盘点资料格式无效，请检查金额、币种、股票信息和保险计划'
      case 401: return '登录需要更新，请选择“继续登录”恢复'
      case 403: return '你没有当前账本的查看或编辑权限'
      case 409: return '资料已被修改或名称重复，请刷新后重试'
      case 412: return '请先配置口令，并开启“展示收入时验证口令”'
      case 423: return '盘点已锁定，请重新验证口令'
      case 429: return '口令错误次数过多，请稍后重试'
      case 503: return '盘点、行情或汇率服务暂时不可用，请稍后重试'
    }
  }
  return reason instanceof Error ? reason.message : '盘点操作失败，请重试'
}

export function isInventoryLockError(reason: unknown) {
  return Boolean(reason && typeof reason === 'object' && 'status' in reason &&
    [401, 403, 412, 423].includes(Number(reason.status)))
}

export function isAbortError(reason: unknown) {
  return reason instanceof DOMException && reason.name === 'AbortError'
}
