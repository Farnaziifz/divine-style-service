import { BasketController } from './basket.controller';

it('returns stock once when two requests read the same active basket item', async () => {
  const updateStock = jest.fn();
  const tx = {
    $executeRaw: jest.fn(),
    tempBasket: { findFirst: async () => ({ id: 'basket' }) },
    tempBasketItem: {
      findFirst: jest
        .fn()
        .mockResolvedValue({ productVariantId: 'v', quantity: 1 }),
      updateMany: jest
        .fn()
        .mockResolvedValueOnce({ count: 1 })
        .mockResolvedValueOnce({ count: 0 }),
    },
    productVariant: { updateMany: updateStock },
  };
  const controller = Object.assign(Object.create(BasketController.prototype), {
    prisma: {
      $transaction: (run: (client: typeof tx) => Promise<void>) => run(tx),
    },
    getBasketResponse: jest.fn(),
  });
  const remove = () => controller.removeItem({ user: { id: 'user' } }, 'item');
  await Promise.all([remove(), remove()]);
  expect(updateStock).toHaveBeenCalledTimes(1);
  expect(updateStock).toHaveBeenCalledWith({
    where: { id: 'v', isDeleted: false },
    data: { stock: { increment: 1 } },
  });
});

describe.each(['checkoutPreview', 'checkout'] as const)(
  '%s basket version',
  (method) => {
    it.each([
      { label: 'quantity changed', items: [{ id: 'line', quantity: 2 }] },
      { label: 'removed last item', items: [] },
      { label: 'changed variant', items: [{ id: 'other', quantity: 1 }] },
    ])(
      'rejects stale basket before charging when $label',
      async ({ items }) => {
        const create = jest.fn();
        const tx = {
          $executeRaw: jest.fn(),
          siteSetting: { findUnique: async () => null },
          tempBasket: { findFirst: async () => ({ items }) },
          order: { create },
        };
        const controller: BasketController = Object.assign(
          Object.create(BasketController.prototype),
          {
            prisma: {
              ...tx,
              user: {
                findUnique: async () => ({
                  name: 'Test',
                  lastName: 'Customer',
                }),
              },
              $transaction: (run: (client: typeof tx) => Promise<void>) =>
                run(tx),
            },
          },
        );
        await expect(
          controller[method](
            { user: { id: 'user' } },
            {
              addressId: 'address',
              basketVersion: 'line:1',
            },
          ),
        ).rejects.toMatchObject({ status: 409 });
        expect(create).not.toHaveBeenCalled();
      },
    );
  },
);
