import { defaultCartOptions } from '../config.js';
import { lineAmount, merchandiseSubtotal } from './model.js';
import { formatMoney } from './money.js';
import { evaluatePromotion } from './promotions.js';
import { freeShippingProgress, shippingAmount, shippingLabel } from './shipping.js';
import { taxAmount } from './tax.js';

export function buildCartView(cart, options = {}) {
  const settings = defaultCartOptions(options);
  const money = (minor) => ({ minor, formatted: formatMoney(minor, settings.locale, settings.currency) });
  const subtotalMinor = merchandiseSubtotal(cart);
  const promo = evaluatePromotion(settings.promoCode, {
    subtotalMinor,
    shippingMinor: shippingAmount(subtotalMinor, settings.shipping),
    now: settings.now,
    shopTimeZone: settings.shopTimeZone,
    locale: settings.locale,
    currency: settings.currency
  });
  // A free-shipping code waives the delivery charge; every other code reduces
  // the merchandise amount that delivery and tax are worked out from.
  const qualifyingSubtotalMinor = promo.freeShipping ? subtotalMinor : subtotalMinor - promo.discountMinor;
  const shippingMinor = promo.freeShipping ? 0 : shippingAmount(qualifyingSubtotalMinor, settings.shipping);
  const taxMinor = taxAmount(qualifyingSubtotalMinor + shippingMinor, settings.taxRate);
  const totalMinor = qualifyingSubtotalMinor + shippingMinor + taxMinor;

  return {
    items: (cart?.items || []).map((item) => ({
      id: item.id,
      name: item.name,
      quantity: item.quantity,
      unitPrice: money(item.unitAmount),
      lineTotal: money(lineAmount(item))
    })),
    subtotal: money(subtotalMinor),
    shipping: { label: shippingLabel(shippingMinor, settings.shipping), amount: money(shippingMinor) },
    tax: money(taxMinor),
    total: money(totalMinor),
    promoCodeRow: {
      label: 'Promo code',
      code: promo.code,
      status: promo.status,
      message: promo.message,
      applied: promo.applied,
      discount: money(promo.discountMinor),
      discountMinor: promo.discountMinor
    },
    freeShippingProgress: freeShippingProgress(
      qualifyingSubtotalMinor,
      settings.shipping,
      (minor) => money(minor).formatted,
      promo.freeShipping ? promo.promotionCode : ''
    )
  };
}
