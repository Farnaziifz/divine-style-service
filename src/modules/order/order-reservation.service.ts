import { Injectable } from '@nestjs/common';
import { RESERVATION_TTL_MS } from './reservation.constants';
import { Prisma } from '@prisma/client';

/**
 * Abandons a still-pending order: fails its payment transaction, cancels the
 * order, restores any discount-code usage, and releases the stock it was
 * holding. Shared by the checkout stale-order cleanup, both payment provider
 * callback failure paths, and the background reservation sweeper — those all
 * used to reimplement this sequence independently.
 */
@Injectable()
export class OrderReservationService {
  async releaseOrder(
    tx: Prisma.TransactionClient,
    orderId: string,
    restoreBasket = false,
  ): Promise<boolean> {
    const order = await tx.order.findFirst({
      where: { id: orderId, isDeleted: false },
      select: { id: true, userId: true, discountCode: true },
    });
    if (!order) return false;

    if (
      !restoreBasket &&
      (await tx.paymentTransaction.findFirst({
        where: {
          orderId,
          status: 'INITIATED',
          isDeleted: false,
          OR: [
            { retryAt: { not: null } },
            {
              gatewayStatus: { in: ['VERIFY', 'CALLBACK_RECEIVED', 'SETTLE'] },
            },
          ],
        },
        select: { id: true },
      }))
    )
      return false;

    // Guard: only proceed if the order was still PENDING — if something else
    // (e.g. a payment callback landing at the same moment) already settled
    // it, don't touch stock/discount for an order that isn't abandoned.
    const updated = await tx.order.updateMany({
      where: { id: orderId, paymentStatus: 'PENDING' },
      data: { paymentStatus: 'FAILED', orderStatus: 'CANCELED' },
    });
    if (updated.count === 0) return false;

    await tx.paymentTransaction.updateMany({
      where: { orderId, status: 'INITIATED' },
      data: { status: 'FAILED', retryAt: null, verifiedAt: new Date() },
    });

    // Only the winner of the PENDING -> FAILED transition can issue a refund.
    const debit = await tx.creditLedgerEntry.findFirst({
      where: { checkoutOrderId: orderId, reason: 'USED' },
    });
    if (debit) {
      const amount = debit.amount.negated();
      await tx.wallet.update({
        where: { id: debit.walletId },
        data: { balance: { increment: amount } },
      });
      await tx.creditLedgerEntry.create({
        data: {
          checkoutOrderId: orderId,
          walletId: debit.walletId,
          amount,
          reason: 'ADJUSTMENT',
        },
      });
    }

    if (order.discountCode) {
      await tx.discountCode.updateMany({
        where: {
          code: order.discountCode,
          usedCount: { gt: 0 },
          isDeleted: false,
        },
        data: { usedCount: { decrement: 1 } },
      });
    }

    const items = await tx.orderItem.findMany({
      where: { orderId, isDeleted: false },
      select: { productVariantId: true, quantity: true },
    });
    const quantityByVariant = new Map<string, number>();
    for (const item of items) {
      quantityByVariant.set(
        item.productVariantId,
        (quantityByVariant.get(item.productVariantId) ?? 0) + item.quantity,
      );
    }
    // Transfer the existing reservation. Never make those units available twice.
    if (restoreBasket) {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`checkout:${order.userId}`}))`;
      const basket = await tx.tempBasket.findFirst({
        where: { userId: order.userId },
        orderBy: [{ isDeleted: 'asc' }, { createdAt: 'desc' }],
      });
      if (basket) {
        await tx.tempBasket.update({
          where: { id: basket.id },
          data: { isDeleted: false, deletedAt: null },
        });
        const reservedUntil = new Date(Date.now() + RESERVATION_TTL_MS);
        for (const [productVariantId, quantity] of quantityByVariant) {
          const key = { basketId: basket.id, productVariantId };
          const restored = await tx.tempBasketItem.updateMany({
            where: { ...key, isDeleted: true },
            data: {
              isDeleted: false,
              deletedAt: null,
              quantity,
              reservedUntil,
            },
          });
          if (!restored.count) {
            await tx.tempBasketItem.upsert({
              where: { basketId_productVariantId: key },
              create: { ...key, quantity, reservedUntil },
              update: { quantity: { increment: quantity }, reservedUntil },
            });
          }
        }
        return true;
      }
    }
    for (const [productVariantId, quantity] of quantityByVariant.entries()) {
      await tx.productVariant.updateMany({
        where: { id: productVariantId, isDeleted: false },
        data: { stock: { increment: quantity } },
      });
    }

    return true;
  }

  /**
   * Called from a gateway callback when the payment provider just confirmed
   * a real success but the guarded PENDING→PAID update matched nothing —
   * meaning the sweeper (or a prior failure path) already released this
   * order before the confirmation arrived (slow network, slow bank OTP, or
   * the callback simply landing more than RESERVATION_TTL_MS after
   * checkout). The gateway's word is authoritative: the customer's money is
   * gone, so we re-apply the stock/discount reservation this order needs
   * and hand it back to the caller to mark PAID — we never silently drop a
   * confirmed payment on the floor just because we gave up on it early.
   *
   * Caller must hold the per-order advisory lock (orderSettleLockKey) and
   * must re-check paymentStatus !== 'PAID' itself if calling this outside
   * the normal callback flow, to stay idempotent against double callbacks.
   */
  async confirmPaidAfterRelease(
    tx: Prisma.TransactionClient,
    orderId: string,
  ): Promise<{ resurrected: boolean; stockShortages: string[] }> {
    const order = await tx.order.findFirst({
      where: { id: orderId, isDeleted: false },
      select: { id: true, paymentStatus: true, discountCode: true },
    });
    if (!order || order.paymentStatus === 'PAID') {
      return { resurrected: false, stockShortages: [] };
    }

    const refund = await tx.creditLedgerEntry.findFirst({
      where: { checkoutOrderId: orderId, reason: 'ADJUSTMENT' },
    });
    if (refund) {
      const charged = await tx.wallet.updateMany({
        where: { id: refund.walletId, balance: { gte: refund.amount } },
        data: { balance: { decrement: refund.amount } },
      });
      if (!charged.count)
        throw new Error(
          'Late payment requires wallet reconciliation for order ' + orderId,
        );
      await tx.creditLedgerEntry.create({
        data: {
          checkoutOrderId: orderId,
          walletId: refund.walletId,
          amount: refund.amount.negated(),
          reason: 'USED',
        },
      });
    }

    const items = await tx.orderItem.findMany({
      where: { orderId, isDeleted: false },
      select: { productVariantId: true, quantity: true },
    });
    const quantityByVariant = new Map<string, number>();
    for (const item of items) {
      quantityByVariant.set(
        item.productVariantId,
        (quantityByVariant.get(item.productVariantId) ?? 0) + item.quantity,
      );
    }

    // بهترین تلاش برای رزرو دوباره موجودی؛ حتی اگر موجودی کم بیاید، چون پول
    // واقعاً از مشتری گرفته شده، سفارش باید PAID شود — کمبود فقط لاگ می‌شود
    // تا ادمین دستی رسیدگی کند، هرگز نباید مانع تکمیل یک پرداخت واقعی شود.
    const stockShortages: string[] = [];
    for (const [productVariantId, quantity] of quantityByVariant.entries()) {
      const result = await tx.productVariant.updateMany({
        where: {
          id: productVariantId,
          isDeleted: false,
          stock: { gte: quantity },
        },
        data: { stock: { decrement: quantity } },
      });
      if (result.count === 0) {
        stockShortages.push(productVariantId);
      }
    }

    if (order.discountCode) {
      await tx.discountCode.updateMany({
        where: { code: order.discountCode, isDeleted: false },
        data: { usedCount: { increment: 1 } },
      });
    }

    return { resurrected: true, stockShortages };
  }
}
