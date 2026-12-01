import type { PrismaClient } from '@prisma/client';

type OrderBasis = { id: string; customerId: string; salesType: string | null; piId: string | null };

export function piCurrencyCode(value: string | null | undefined) {
  const code = value?.trim().toUpperCase();
  return code && /^[A-Z]{3}$/.test(code) && code !== 'XXX' && code !== 'XTS' ? code : null;
}

export async function orderPiCurrencies(client: Pick<PrismaClient, 'pi'>, orders: OrderBasis[]) {
  const external = orders.filter(order => order.salesType === 'EXTERNAL' && order.piId);
  const currencies = new Map<string, string>();
  if (!external.length) return currencies;
  const invoices = await client.pi.findMany({
    where: { id: { in: [...new Set(external.map(order => order.piId!))] }, status: 'CONFIRMED', salesType: 'EXTERNAL' },
    select: { id: true, customerId: true, currency: true },
  });
  const byId = new Map(invoices.map(invoice => [invoice.id, invoice]));
  for (const order of external) {
    const invoice = byId.get(order.piId!);
    const code = piCurrencyCode(invoice?.currency);
    if (code && invoice?.customerId === order.customerId) currencies.set(order.id, code);
  }
  return currencies;
}
