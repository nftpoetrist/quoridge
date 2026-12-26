import { formatUnits } from 'viem';

/** Cuts instead of rounding, so it never shows more than there is. Everything the bridge moves has 18 decimals. */
export function short(value: bigint, decimals = 18) {
  const [whole = '0', fraction = ''] = formatUnits(value, decimals).split('.');
  const shown = fraction.slice(0, 5).replace(/0+$/, '');
  if (value > 0n && whole === '0' && !shown) return '<0.00001';
  return shown ? `${whole}.${shown}` : whole;
}

/** Like short, for amounts of very different sizes: about seven digits, and at least four that say something. */
export function fine(value: bigint, decimals: number) {
  const [whole = '0', fraction = ''] = formatUnits(value, decimals).split('.');
  const digits = whole === '0' ? Math.max(5, fraction.search(/[1-9]/) + 4) : Math.max(2, 7 - whole.length);
  const shown = fraction.slice(0, digits).replace(/0+$/, '');
  return shown ? `${whole}.${shown}` : whole;
}

/** A balance: like fine, so that it fits under each end of a form on a phone. Dust is not written out. */
export function held(value: bigint, decimals: number) {
  const text = short(value, decimals);
  return text.startsWith('<') ? text : fine(value, decimals);
}

/** A price: five digits that say something, written out also when it is very small. */
export function price(value: number) {
  const digits = Math.min(18, Math.max(0, 4 - Math.floor(Math.log10(value))));
  const text = value.toFixed(digits);
  return text.includes('.') ? text.replace(/\.?0+$/, '') : text;
}
