import { OfflineSaleService } from './offline-sale.service';

function fixture(stock = 1) {
  const db: any = {
    siteSetting: { findUnique: async () => null },
    productVariant: {
      findMany: async () => [{ id: 'v', productId: 'p', sku: 'SKU', product: { id: 'p', title: 'Product', costPrice: 20000, isDeleted: false } }],
      updateMany: async () => ({ count: stock }),
    },
    offlineSale: { create: jest.fn(async ({ data }) => ({ id: 'sale', ...data })) },
    snappFinanceRecord: { findUnique: async () => null, upsert: jest.fn() },
  };
  db.$transaction = (fn: any) => fn(db);
  return { db, service: new OfflineSaleService(db, {} as any) };
}
const input = {
  channel: 'حضوری', soldAt: '2026-12-20T12:00:00+03:30', paymentMethod: 'SNAPPPAY' as const,
  commissionPercent: 10, snappFeePercent: 16.6, paymentReference: 'link-123',
  items: [{ productId: 'p', productVariantId: 'v', quantity: 1, unitPrice: 50000 }],
};

it('keeps venue commission and Snapp fee separate, deducted exactly once from net receipts', async () => {
  const { service, db } = fixture();
  const result = await service.create(input);
  expect(result).toMatchObject({ payableAmount: 50000, commissionAmount: 5000, snappFeeAmount: 8300, netAmount: 36700, costOfGoods: 20000, paymentReference: 'link-123' });
  expect(db.snappFinanceRecord.upsert).toHaveBeenCalledWith(expect.objectContaining({ where: { sourceKey: 'offline:sale' }, create: expect.objectContaining({ feePercent: 16.6 }) }));
});
it('does not charge a Snapp fee to a cash sale', async () => {
  const { service, db } = fixture();
  const result = await service.create({ ...input, paymentMethod: 'CASH' });
  expect(result.netAmount).toBe(45000);
  expect(result.snappFeeAmount).toBe(0);
  expect(db.snappFinanceRecord.upsert).not.toHaveBeenCalled();
});
it('does not capture a receivable when stock reservation fails', async () => {
  const { service, db } = fixture(0);
  await expect(service.create(input)).rejects.toThrow('موجودی کافی نیست');
  expect(db.offlineSale.create).not.toHaveBeenCalled();
  expect(db.snappFinanceRecord.upsert).not.toHaveBeenCalled();
});
it('requires a successful payment date for a manually recorded Snapp sale', async () => {
  const { service } = fixture();
  await expect(service.create({ ...input, soldAt: undefined })).rejects.toThrow('تاریخ پرداخت');
});
