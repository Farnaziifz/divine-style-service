import { toGregorian } from 'jalaali-js';
import { DEFAULT_FINANCE, expectedSettlement, tehranJalali, SnappFinanceService, captureSnappFinance } from './snapp-finance.service';

const jd = (year: number, month: number, day: number) => {
  const g = toGregorian(year, month, day);
  return new Date(`${g.gy}-${String(g.gm).padStart(2, '0')}-${String(g.gd).padStart(2, '0')}T12:00:00+03:30`);
};

describe('Snapp finance accounting', () => {
  it('maps the supplied 29 Azar example to 5 Bahman, not 5 Dey or 60 days later', () => {
    expect(tehranJalali(expectedSettlement(jd(1405, 9, 29), DEFAULT_FINANCE))).toEqual({ jy: 1405, jm: 11, jd: 5 });
  });
  it('handles year rollover and clamps a day beyond the target month length', () => {
    expect(tehranJalali(expectedSettlement(jd(1405, 12, 20), DEFAULT_FINANCE))).toEqual({ jy: 1406, jm: 2, jd: 5 });
    expect(tehranJalali(expectedSettlement(jd(1405, 7, 1), { ...DEFAULT_FINANCE, monthOffset: 1, paymentDay: 31 }))).toEqual({ jy: 1405, jm: 8, jd: 30 });
  });
  it('uses Tehran calendar even when UTC is still the previous day', () => {
    const g = toGregorian(1405, 10, 1);
    expect(tehranJalali(new Date(`${g.gy}-${g.gm}-${g.gd}T00:05:00+03:30`)).jm).toBe(10);
  });

  function fixture() {
    const receipts = [
      { id: 'r1', sourceKey: 'order:o', amount: 10000, receivedAt: jd(1405, 11, 5) },
      { id: 'r2', sourceKey: 'order:o', amount: 31700, receivedAt: jd(1405, 12, 5) },
    ];
    const db: any = {
      siteSetting: { findUnique: async () => null },
      snappFinanceRecord: { findMany: async () => [] },
      snappFinanceReceipt: { findMany: async () => receipts },
      order: { findMany: async () => [{ id: 'o', orderCode: 'DV', orderStatus: 'PAID', paidAt: jd(1405, 9, 29), payableAmount: 50000, shippingCost: 0, items: [{ quantity: 1, costPrice: 20000, product: { costPrice: 99999 } }] }] },
      offlineSale: { findMany: async () => [] },
    };
    return { db, service: new SnappFinanceService(db), receipts };
  }

  it('deducts 16.6% once, with sale income in Azar and no bank income until Bahman', async () => {
    const { service } = fixture();
    const sale = await service.report(1405, 9);
    expect(sale.sales).toMatchObject({ count: 1, grossAmount: 50000, feeAmount: 8300, netReceivable: 41700, profit: 21700 });
    expect(sale.cashflow.receivedAmount).toBe(0);
    const bahman = await service.report(1405, 11);
    expect(bahman.sales.grossAmount).toBe(0);
    expect(bahman.cashflow.receivedAmount).toBe(10000);
    expect((await service.report(1405, 12)).cashflow.receivedAmount).toBe(31700);
  });

  it('preserves the actual ledger and computes a partial outstanding balance', async () => {
    const { service, receipts } = fixture();
    receipts.pop();
    const row = (await service.rows())[0];
    expect(row).toMatchObject({ status: 'PARTIAL', receivedAmount: 10000, outstanding: 31700 });
  });

  it('does not count canceled orders as sales or discard their bank receipt history', async () => {
    const { service, db } = fixture();
    db.order.findMany = async () => [{ id: 'o', orderCode: 'DV', orderStatus: 'CANCELED', paidAt: jd(1405, 9, 29), payableAmount: 50000, shippingCost: 0, items: [] }];
    expect((await service.report(1405, 9)).sales.grossAmount).toBe(0);
    expect((await service.report(1405, 11)).cashflow.receivedAmount).toBe(10000);
    expect((await service.rows())[0].status).toBe('CANCELED');
  });

  it('snapshots a saved rate rather than overwriting it with new settings', async () => {
    const db: any = {
      siteSetting: { findUnique: async () => ({ value: JSON.stringify({ ...DEFAULT_FINANCE, feePercent: 20 }) }) },
      snappFinanceRecord: { findUnique: async () => ({ feePercent: 16.6, expectedAt: jd(1405, 11, 5), expectedSource: 'MANUAL' }), upsert: jest.fn() },
    };
    await captureSnappFinance(db, 'order:o', jd(1405, 9, 29));
    expect(db.snappFinanceRecord.upsert.mock.calls[0][0].update).toMatchObject({ feePercent: 16.6, expectedSource: 'MANUAL' });
  });

  it('deduplicates repeated submissions of the same receipt and rejects changed payloads', async () => {
    const { db, service } = fixture();
    let record: any = null;
    db.$transaction = (fn: any) => fn(db);
    db.$executeRaw = jest.fn();
    db.snappFinanceReceipt.findUnique = async () => record;
    db.snappFinanceReceipt.create = jest.fn(async ({ data }) => { record = { ...data, isDeleted: false }; return record; });
    const input = { amount: 8300, receivedAt: jd(1404, 11, 5).toISOString(), idempotencyKey: 'receipt-key' };
    await service.receive('order:o', input, 'admin');
    await service.receive('order:o', input, 'admin');
    expect(db.snappFinanceReceipt.create).toHaveBeenCalledTimes(1);
    await expect(service.receive('order:o', { ...input, amount: 9000 }, 'admin')).rejects.toThrow();
  });
});
