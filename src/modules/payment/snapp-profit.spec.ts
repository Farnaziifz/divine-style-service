import { OrderController } from '../order/order.controller';
import { SnappPayController } from './snapp-pay.controller';
import { SnappPayService } from './snapp-pay.service';

const admin = { user: { role: 'ADMIN' } };
const remove = {
  confirm: true,
  returnToStock: false,
  items: [{ orderItemId: 'aaaaaaaa', quantity: 0 }],
};

function fixture() {
  const items = [
    { id: 'aaaaaaaa', unitPrice: 100000, unitDiscountPrice: 80000, quantity: 1, costPrice: 50000 },
    { id: 'bbbbbbbb', unitPrice: 120000, unitDiscountPrice: null, quantity: 1, costPrice: 70000 },
  ];
  const order = {
    orderCode: 'DV-1', orderStatus: 'PAID', paymentStatus: 'PAID', payments: [], comments: [],
    totalAmount: 200000, discountAmount: 20000, shippingCost: 10000,
    packagingCost: 0, payableAmount: 185000, items,
  };
  const db = {
    $executeRaw: jest.fn(),
    $transaction: jest.fn(fn => fn(db)),
    paymentTransaction: {
      findFirst: async () => ({ status: 'PAID', authority: 'mock', order }),
      update: jest.fn(),
      updateMany: async () => ({ count: 1 }),
    },
    orderItem: { update: jest.fn() },
    order: {
      update: async ({ data }) => Object.assign(order, data),
      findFirst: async () => order,
    },
    siteSetting: { findUnique: async () => ({ value: '2000' }) },
  };
  const gateway = {
    getSettings: async () => ({ commissionType: 1 }),
    buildOrderPayload: SnappPayService.prototype.buildOrderPayload,
    toSnappMobile: jest.fn(),
    update: jest.fn(),
    cancel: jest.fn(),
    getStatus: async () => ({ status: 'CANCEL' }),
    isMockMode: () => true,
  };
  const controller = new SnappPayController(db as any, gateway as any);
  const details = new OrderController(db as any, undefined as any);
  return { db, gateway, controller, order, details };
}

describe('Snapp Pay discounted sales', () => {
  it('removes only the discounted line and its coupon share, preserving wallet credit', async () => {
    const { controller, db, gateway, order, details } = fixture();
    const result = await controller.update(admin, 'tx', remove);
    expect(result).toMatchObject({ refundAmount: 72000, payableAmount: 113000 });
    expect(gateway.update.mock.calls[0][1]).toMatchObject({
      amount: 1130000, discountAmount: 120000, externalSourceAmount: 50000,
    });
    expect(db.orderItem.update).toHaveBeenCalledWith({
      where: { id: 'aaaaaaaa' },
      data: expect.objectContaining({ isDeleted: true, quantity: 0 }),
    });
    expect(order).toMatchObject({ totalAmount: 120000, discountAmount: 12000 });
    // Model the active-item filter used when reloading the order.
    order.items = order.items.slice(1);
    expect((await details.findOneByCode(admin, 'test')).financials).toMatchObject({
      walletApplied: 5000, costOfGoods: 70000, netProfit: 31000,
    });
  });

  it('keeps payment history but removes profit and costs on cancellation', async () => {
    const { controller, details } = fixture();
    await controller.cancel(admin, 'tx', { confirm: true, returnToStock: false });
    expect(await details.findOneByCode(admin, 'test')).toMatchObject({
      orderStatus: 'CANCELED', paymentStatus: 'PAID',
      financials: { netProfit: 0, costOfGoods: 0, packagingCostForProfit: 0 },
    });
  });

  it('does not change the sale when the gateway rejects the reduction', async () => {
    const { controller, db, gateway } = fixture();
    gateway.update.mockRejectedValueOnce(new Error('rejected'));
    await expect(controller.update(admin, 'tx', remove)).rejects.toThrow('rejected');
    expect(db.$transaction).not.toHaveBeenCalled();
  });
});
