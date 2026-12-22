import { formatUnits } from 'viem';

/** Cuts instead of rounding, so it never shows more than there is. Both tokens have 18 decimals. */
export function short(value: bigint) {
  const [whole = '0', fraction = ''] = formatUnits(value, 18).split('.');
  const decimals = fraction.slice(0, 5).replace(/0+$/, '');
  if (value > 0n && whole === '0' && !decimals) return '<0.00001';
  return decimals ? `${whole}.${decimals}` : whole;
}
