export function orderNetAmount(order: { amount: number; amountWithoutTax: number | null; taxRate: number | null }) {
  const net = order.amountWithoutTax ?? (order.taxRate === 0 ? order.amount : null);
  return net !== null && Number.isFinite(net) && net >= 0 ? net : null;
}
