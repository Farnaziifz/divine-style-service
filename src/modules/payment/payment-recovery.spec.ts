import { Prisma } from '@prisma/client';
import { PaymentController } from './payment.controller';
import { mockPaymentsEnabled } from './payment-mode';
import { OrderReservationService } from '../order/order-reservation.service';

it('requires explicit test or development mode for simulated payments', () => {
  expect(() => mockPaymentsEnabled({})).toThrow();
  expect(() =>
    mockPaymentsEnabled({ NODE_ENV: 'production', PAYMENT_MODE: 'mock' }),
  ).toThrow();
  expect(mockPaymentsEnabled({ NODE_ENV: 'test', PAYMENT_MODE: 'mock' })).toBe(
    true,
  );
  expect(mockPaymentsEnabled({ PAYMENT_MODE: 'real' })).toBe(false);
});

function reservation() {
  return {
    $executeRaw: jest.fn(),
    order: {
      findFirst: jest.fn().mockResolvedValue({ userId: 'u' }),
      updateMany: jest
        .fn()
        .mockResolvedValueOnce({ count: 1 })
        .mockResolvedValue({ count: 0 }),
    },
    paymentTransaction: { findFirst: jest.fn(), updateMany: jest.fn() },
    wallet: {
      update: jest.fn(),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    creditLedgerEntry: {
      findFirst: jest
        .fn()
        .mockResolvedValue({
          walletId: 'w',
          amount: new Prisma.Decimal(-30000),
        }),
      create: jest.fn(),
    },
    orderItem: {
      findMany: jest
        .fn()
        .mockResolvedValue([{ quantity: 1, productVariantId: 'v' }]),
    },
    productVariant: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
    tempBasket: {
      findFirst: jest.fn().mockResolvedValue({ id: 'b' }),
      update: jest.fn(),
    },
    tempBasketItem: {
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      upsert: jest.fn(),
    },
  };
}

const service = new OrderReservationService();
it('refunds only once and transfers the stock hold to the restored basket', async () => {
  const tx = reservation();
  await service.releaseOrder(tx as any, 'o', true);
  await service.releaseOrder(tx as any, 'o', true);
  expect(tx.wallet.update).toHaveBeenCalledTimes(1);
  expect(
    tx.wallet.update.mock.calls[0][0].data.balance.increment.toNumber(),
  ).toBe(30000);
  expect(
    tx.creditLedgerEntry.create.mock.calls[0][0].data.checkoutOrderId,
  ).toBe('o');
  expect(tx.tempBasketItem.updateMany).toHaveBeenCalledTimes(1);
  expect(tx.productVariant.updateMany).not.toHaveBeenCalled();
});

it('protects unresolved transactions from expiry', async () => {
  const tx = reservation();
  tx.paymentTransaction.findFirst.mockResolvedValue({ id: 'p' });
  expect(await service.releaseOrder(tx as any, 'o')).toBe(false);
  expect(tx.order.updateMany).not.toHaveBeenCalled();
});

it('reclaims refunded credit and stock on a late confirmation after expiry', async () => {
  const tx = reservation();
  await service.releaseOrder(tx as any, 'o');
  tx.creditLedgerEntry.findFirst.mockResolvedValue({
    walletId: 'w',
    amount: new Prisma.Decimal(30000),
  });
  await service.confirmPaidAfterRelease(tx as any, 'o');
  expect(
    tx.wallet.updateMany.mock.calls[0][0].data.balance.decrement.toNumber(),
  ).toBe(30000);
  expect(
    tx.productVariant.updateMany.mock.calls.map(([arg]) => arg.data.stock),
  ).toEqual([{ increment: 1 }, { decrement: 1 }]);
});

function gateway(provider: string) {
  const payment = {
    id: 'p',
    provider,
    orderId: 'o',
    order: { orderCode: 'DV', userId: 'u' },
    authority: '123',
    amount: 100,
    status: 'INITIATED',
    retryAt: null as Date | null,
  };
  const update = jest.fn(({ data }) => {
    Object.assign(payment, data);
    return { count: 1 };
  });
  const db: any = {
    $executeRaw: jest.fn(),
    $transaction: (fn: any) => fn(db),
    paymentTransaction: {
      findFirst: () => payment,
      findUnique: () => payment,
      findUniqueOrThrow: () => payment,
      findMany: () => [payment],
      update,
      updateMany: update,
    },
    order: { updateMany: () => ({ count: 1 }) },
  };
  const bank: any = {
    verifyZarinpalPayment: jest.fn(),
    verifyZibalPayment: jest.fn(),
  };
  const snapp: any = { getStatus: jest.fn(), verifyAndSettle: jest.fn() };
  const releaseOrder = jest.fn();
  const controller = new PaymentController(
    db,
    bank,
    snapp,
    { releaseOrder } as any,
    null as any,
    null as any,
    null as any,
    null as any,
  );
  const hooks = jest
    .spyOn(controller as any, 'runPaidHooks')
    .mockImplementation(() => {});
  jest.spyOn((controller as any).logger, 'error').mockImplementation(() => {});
  return {
    controller,
    bank,
    snapp,
    payment,
    hooks,
    releaseOrder,
    res: { redirect: jest.fn() } as any,
  };
}

it.each(['ZARINPAL', 'ZIBAL'])(
  'recovers %s after a timeout and ignores duplicate callbacks',
  async (provider) => {
    const { controller, bank, payment, hooks, releaseOrder, res } =
      gateway(provider);
    const verify =
      provider === 'ZIBAL'
        ? bank.verifyZibalPayment
        : bank.verifyZarinpalPayment;
    verify
      .mockRejectedValueOnce(new Error('timeout'))
      .mockResolvedValue({ refId: 'ref' });
    const callback = () =>
      provider === 'ZIBAL'
        ? controller.zibalCallback('123', '1', '2', 'o', 'fa', res)
        : controller.zarinpalCallback('123', 'OK', 'fa', res);
    await callback();
    expect(payment.retryAt).toBeInstanceOf(Date);
    expect(releaseOrder).not.toHaveBeenCalled();
    await controller.retryPayments();
    await callback();
    expect(payment.status).toBe('PAID');
    expect(payment.retryAt).toBeNull();
    expect(hooks).toHaveBeenCalledTimes(1);
    expect(verify).toHaveBeenCalledTimes(2);
  },
);

it('keeps Snapp orders on status outage and finalizes after SETTLE', async () => {
  const { controller, snapp, payment, releaseOrder, res } = gateway('SNAPPPAY');
  snapp.verifyAndSettle.mockRejectedValue(new Error('offline'));
  snapp.getStatus
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValue({ status: 'SETTLE' });
  await controller.snappPayCallback(
    { transactionId: 't', state: 'OK' },
    'fa',
    res,
  );
  expect(releaseOrder).not.toHaveBeenCalled();
  expect(payment.retryAt).toBeInstanceOf(Date);
  await controller.retryPayments();
  expect(payment.status).toBe('PAID');
});
