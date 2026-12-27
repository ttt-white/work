// Adapted from Orca validation/positive-safe-integer.ts. See LICENSE in this directory.
export function isPositiveSafeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
}
