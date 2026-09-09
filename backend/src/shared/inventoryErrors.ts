export class InventoryError extends Error {
  constructor(
    public readonly status: 400 | 409 | 412 | 423 | 503,
    public readonly code: string,
    message: string
  ) {
    super(message);
  }
}

export function inventoryLocked(): InventoryError {
  return new InventoryError(
    423, "privacy_locked", "Inventory is locked. Verify your account's income-display passcode again."
  );
}

export function inventoryRevisionConflict(): InventoryError {
  return new InventoryError(
    409, "revision_conflict", "This inventory entry has changed. Refresh the selected month and try again."
  );
}
