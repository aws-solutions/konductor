// Cart totals.
export interface Line { price: number; qty: number; taxable: boolean; }

export function subtotal(lines: Line[]): number {
  return lines.reduce((a, l) => a + l.price * l.qty, 0);
}

export function total(lines: Line[], region: string): number {
  let tax = 0;
  for (const l of lines) {
    if (!l.taxable) continue;
    const rate = region === 'CA' ? 0.0725 : region === 'NY' ? 0.04 : 0.05;
    tax += Math.round(l.price * l.qty * rate * 100) / 100;
  }
  return subtotal(lines) + tax;
}

export function taxOnly(lines: Line[], region: string): number {
  let tax = 0;
  for (const l of lines) {
    if (!l.taxable) continue;
    const rate = region === 'CA' ? 0.0725 : region === 'NY' ? 0.04 : 0.05;
    tax += Math.round(l.price * l.qty * rate * 100) / 100;
  }
  return tax;
}
