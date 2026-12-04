export function shippingAmount(subtotalMinor, shipping = {}) {
  const threshold = shipping.freeOverMinor;
  if (Number.isFinite(threshold) && subtotalMinor >= threshold) return 0;
  return Math.max(0, Number(shipping.flatMinor) || 0);
}

export function shippingLabel(amountMinor, shipping = {}) {
  return amountMinor === 0 ? 'Free delivery' : (shipping.label || 'Delivery');
}

// Progress toward the free delivery threshold, as plain data. `formatMinor`
// localizes the shortfall for the message. `waivedByCode` names a promo code
// that waives delivery even though the threshold is not reached.
export function freeShippingProgress(qualifyingSubtotalMinor, shipping = {}, formatMinor = String, waivedByCode = '') {
  const threshold = shipping?.freeOverMinor;
  const waived = waivedByCode ? `Free delivery applied with ${waivedByCode}.` : '';
  if (!Number.isFinite(threshold)) {
    return {
      thresholdMinor: null,
      qualifyingSubtotalMinor,
      remainingMinor: null,
      reached: false,
      percentage: 0,
      message: waived || 'Free delivery is not available for this delivery method.'
    };
  }
  const reached = qualifyingSubtotalMinor >= threshold;
  const remainingMinor = Math.max(0, threshold - qualifyingSubtotalMinor);
  const percentage = threshold > 0 ? Math.min(100, Math.floor((qualifyingSubtotalMinor * 100) / threshold)) : 100;
  const message = reached ? 'You have free delivery.' : (waived || `Add ${formatMinor(remainingMinor)} more to get free delivery.`);
  return { thresholdMinor: threshold, qualifyingSubtotalMinor, remainingMinor, reached, percentage, message };
}
