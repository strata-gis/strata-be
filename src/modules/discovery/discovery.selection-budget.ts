import { conflict } from '../../core/errors.js';
const MIB = 1_048_576;
const MAX_BYTES = 2_147_483_648;
export function allocateSelectionBudget(items: Array<{ mode: 'file' | 'service'; estimatedBytes?: number; maxBytes?: number }>, budget: number, price: number) {
  const minimum = items.map((item) => item.mode === 'service' || !price ? 0 : Math.ceil((item.estimatedBytes ?? 1) / MIB) * price);
  const required = minimum.reduce((total, value) => total + value, 0);
  if (required > budget) throw conflict('Budget does not cover the selected files', 'discovery_budget_insufficient');
  const fileCount = items.filter((item) => item.mode === 'file').length;
  const extra = fileCount ? Math.floor((budget - required) / fileCount) : 0;
  return items.map((item, index) => {
    if (item.mode === 'service') return { maxCredits: 0, maxBytes: 0 };
    const maxCredits = minimum[index]! + extra;
    const maxBytes = Math.min(item.maxBytes ?? MAX_BYTES, MAX_BYTES, price ? Math.floor(maxCredits / price) * MIB : MAX_BYTES);
    if (!maxBytes || (item.estimatedBytes ?? 0) > maxBytes) throw conflict('Authorized byte limit does not cover the selected file', 'discovery_budget_insufficient');
    return { maxBytes, maxCredits };
  });
}
