import promotions from '../../data/promotions.json' with { type: 'json' };
import { formatMoney, roundHalfAwayFromZero } from './money.js';

export function promotionByCode(code) {
  const wanted = String(code).trim().toUpperCase();
  return promotions.find((promotion) => promotion.code === wanted);
}

// The calendar date (YYYY-MM-DD) of an instant in a time zone, or null when
// either the instant or the zone cannot be used.
export function shopDate(now, timeZone) {
  const usableNow = now instanceof Date || typeof now === 'string' || Number.isFinite(now);
  if (!usableNow || typeof timeZone !== 'string' || timeZone === '') return null;
  const instant = new Date(now);
  if (Number.isNaN(instant.getTime())) return null;
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone, year: 'numeric', month: '2-digit', day: '2-digit'
    }).formatToParts(instant);
    const part = (type) => parts.find((entry) => entry.type === type).value;
    return `${part('year')}-${part('month')}-${part('day')}`;
  } catch {
    return null;
  }
}

function rejected(status, message) {
  return { status, message, applied: false, discountMinor: 0, freeShipping: false };
}

// Decides whether a promo code applies to a cart. Never throws on bad input;
// a rejected code reports why and discounts nothing.
// The minimum is checked against the merchandise subtotal before any discount.
export function evaluatePromotion(rawCode, { subtotalMinor, shippingMinor, now, shopTimeZone, locale, currency }) {
  if (rawCode === undefined || rawCode === null) return { code: '', ...rejected('none', '') };
  if (typeof rawCode !== 'string') return { code: '', ...rejected('invalid', 'Enter the promo code as text.') };
  const code = rawCode.trim();
  if (code === '') return { code, ...rejected('none', '') };

  const promotion = promotionByCode(code);
  if (!promotion) return { code, ...rejected('invalid', `${code} is not a valid promo code.`) };

  const today = shopDate(now, shopTimeZone);
  if (today === null) {
    return { code, ...rejected('unavailable', `${promotion.code} cannot be checked right now. Try again shortly.`) };
  }
  if (today > promotion.lastDay) return { code, ...rejected('expired', `${promotion.code} has expired.`) };
  if (subtotalMinor < promotion.minSubtotalMinor) {
    const minimum = formatMoney(promotion.minSubtotalMinor, locale, currency);
    return { code, ...rejected('minimum-not-met', `${promotion.code} needs a subtotal of at least ${minimum}.`) };
  }

  let discountMinor = 0;
  let freeShipping = false;
  let message = `${promotion.code} applied.`;
  if (promotion.type === 'percent') {
    discountMinor = Math.min(roundHalfAwayFromZero(subtotalMinor * promotion.percent, 100), subtotalMinor);
  } else if (promotion.type === 'fixed') {
    discountMinor = Math.min(promotion.amountMinor, subtotalMinor);
  } else if (promotion.type === 'free-shipping') {
    freeShipping = true;
    discountMinor = shippingMinor;
    if (shippingMinor === 0) message = `${promotion.code} applied. Delivery is already free.`;
  }
  return { code, status: 'applied', message, applied: true, discountMinor, freeShipping, promotionCode: promotion.code };
}
