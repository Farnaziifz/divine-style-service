import { captureSnappFinance } from '../snapp-finance/snapp-finance.service';
import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  Get,
  Logger,
  Param,
  Post,
  Query,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Response } from 'express';
import { AuthGuard } from '@nestjs/passport';
import { Cron } from '@nestjs/schedule';
import { toJalaali } from 'jalaali-js';
import { PrismaService } from '../shared/prisma/prisma.service';
import { PaginationDto } from '../shared/dtos/pagination.dto';
import { PaymentService } from './payment.service';
import { SnappPayService } from './snapp-pay.service';
import { OrderReservationService } from '../order/order-reservation.service';
import { orderSettleLockKey } from '../order/reservation.constants';
import { SmsTextService } from '../shared/sms/sms-text.service';
import { CashbackGrantService } from '../loyalty/cashback-incentive/cashback-grant.service';
import { CouponTriggerService } from '../loyalty/coupon-incentive/coupon-trigger.service';
import { ReferralCashbackService } from '../referral/referral-cashback.service';
import { countWelcomeTierPurchases } from '../discount/welcome-tier.count';
import { welcomeTierForPriorPaidCount } from '../discount/welcome-tier.rules';

@ApiTags('Payment')
@Controller('payments')
export class PaymentController {
  private readonly logger = new Logger(PaymentController.name);
  private readonly providerOptions = ['ZARINPAL', 'ZIBAL'] as const;
  private readonly orderRegisteredTemplateId = Number(
    process.env.SMS_IR_ORDER_TEMPLATE_ID?.trim() || '852827',
  );
  private readonly adminOrderNotificationTemplateId = Number(
    process.env.SMS_IR_ADMIN_ORDER_TEMPLATE_ID?.trim() || '866043',
  );

  constructor(
    private readonly prisma: PrismaService,
    private readonly paymentService: PaymentService,
    private readonly snappPay: SnappPayService,
    private readonly orderReservation: OrderReservationService,
    private readonly smsText: SmsTextService,
    private readonly cashbackGrant: CashbackGrantService,
    private readonly couponTrigger: CouponTriggerService,
    private readonly referralCashback: ReferralCashbackService,
  ) {}

  private formatOrderDateJalali(date: Date): string {
    const { jy, jm, jd } = toJalaali(date);
    return `${jy}/${String(jm).padStart(2, '0')}/${String(jd).padStart(2, '0')}`;
  }

  private formatOrderItemsTitle(titles: string[]): string {
    const maxItems = 3;
    const shown = titles.slice(0, maxItems).join('، ');
    const rest = titles.length - maxItems;
    return rest > 0 ? `${shown} و ${rest} مورد دیگر` : shown;
  }

  /**
   * Fired only once a payment actually clears — not at checkout/order
   * creation, so a user who abandons the gateway never gets a "order
   * registered" SMS for an order that was never paid for.
   */
  private async notifyOrderPaid(
    orderId: string,
    customerMobile: string | undefined,
    orderCode: string,
    payableAmount: number,
    discountCode: string | null,
  ): Promise<void> {
    try {
      const recipients = await this.prisma.orderNotificationPhone.findMany({
        where: { isActive: true, isDeleted: false },
        select: { phoneNumber: true },
      });
      const adminParams =
        this.smsText.buildAdminOrderNotificationTemplateParams({
          phone: customerMobile ?? '-',
          orderNumber: orderCode,
          price: payableAmount.toLocaleString('fa-IR'),
          code: discountCode ?? '-',
        });
      await Promise.all(
        recipients.map((r) =>
          this.smsText.sendTemplateMessage(
            r.phoneNumber,
            this.adminOrderNotificationTemplateId,
            adminParams,
          ),
        ),
      );

      if (customerMobile) {
        const order = await this.prisma.order.findUnique({
          where: { id: orderId },
          select: {
            paidAt: true,
            createdAt: true,
            items: {
              where: { isDeleted: false },
              select: { title: true },
            },
          },
        });
        const itemTitles = order?.items.map((i) => i.title) ?? [];
        const orderDate = order?.paidAt ?? order?.createdAt ?? new Date();

        await this.smsText.sendTemplateMessage(
          customerMobile,
          this.orderRegisteredTemplateId,
          this.smsText.buildOrderRegisteredTemplateParams({
            title: this.formatOrderItemsTitle(itemTitles),
            orderNumber: orderCode,
            date: this.formatOrderDateJalali(orderDate),
            price: `${payableAmount.toLocaleString('fa-IR')} تومان`,
          }),
        );
      }
    } catch {
      // Notification failure must never affect the payment callback flow.
    }
  }

  /** Best-effort — a cashback grant failure must never affect the payment callback flow. */
  private async grantCashbackForOrder(orderId: string): Promise<void> {
    try {
      await this.cashbackGrant.grantForOrder(orderId);
    } catch {
      // swallow — see comment above.
    }
  }

  /** Best-effort — a coupon trigger evaluation failure must never affect the payment callback flow. */
  private async evaluateCouponTriggersForOrder(orderId: string): Promise<void> {
    try {
      await this.couponTrigger.onOrderCompleted(orderId);
    } catch {
      // swallow — see comment above.
    }
  }

  /** Best-effort — a referral cashback failure must never affect the payment callback flow. */
  private async grantReferralCashbackForOrder(orderId: string): Promise<void> {
    try {
      await this.referralCashback.grantForOrder(orderId);
    } catch {
      // swallow — see comment above.
    }
  }

  /**
   * تخفیف پلکانی خوش‌آمدگویی کاملاً خودکار است (بدون کد) — بر اساس تعداد
   * سفارش‌های PAID مشتری در چک‌اوت محاسبه می‌شود (welcome-tier.rules.ts).
   * اینجا فقط پس از پرداخت این سفارش، اگر هنوز پلهٔ بعدی باقی مانده، یک
   * پیامک اطلاع‌رسانی (بدون کد) می‌فرستد. Best-effort — نباید روی کال‌بک
   * پرداخت اثر بگذارد.
   */
  private async notifyNextWelcomeTier(
    userId: string,
    customerMobile: string | undefined,
  ): Promise<void> {
    if (!customerMobile) return;
    try {
      const paidCount = await countWelcomeTierPurchases(this.prisma, userId);
      const nextTier = welcomeTierForPriorPaidCount(paidCount);
      if (!nextTier) return;
      const text = this.smsText.buildNextWelcomeStageText(
        nextTier.value,
        nextTier.label,
      );
      await this.smsText.send(customerMobile, text);
    } catch (err) {
      this.logger.error(
        `Welcome discount next-tier notice failed for user ${userId}: ${(err as Error).message}`,
      );
    }
  }

  private parseActiveProviders(
    raw: string | null | undefined,
  ): Array<(typeof this.providerOptions)[number]> {
    if (!raw) return ['ZARINPAL'];
    const trimmed = raw.trim();
    try {
      const parsed = JSON.parse(trimmed);
      if (Array.isArray(parsed)) {
        const normalized = parsed
          .map((x) => String(x).toUpperCase())
          .filter((x) => x === 'ZARINPAL' || x === 'ZIBAL') as Array<
          (typeof this.providerOptions)[number]
        >;
        return normalized.length > 0
          ? Array.from(new Set(normalized))
          : ['ZARINPAL'];
      }
    } catch {
      // ignore
    }
    const normalized = trimmed
      .split(',')
      .map((x) => x.trim().toUpperCase())
      .filter((x) => x === 'ZARINPAL' || x === 'ZIBAL') as Array<
      (typeof this.providerOptions)[number]
    >;
    return normalized.length > 0
      ? Array.from(new Set(normalized))
      : ['ZARINPAL'];
  }

  private normalizeDefaultProvider(
    active: Array<(typeof this.providerOptions)[number]>,
    rawDefault: string | null | undefined,
  ): (typeof this.providerOptions)[number] {
    const desired = String(rawDefault ?? '')
      .trim()
      .toUpperCase();
    const fallback = active[0] ?? 'ZARINPAL';
    if (desired === 'ZARINPAL' || desired === 'ZIBAL') {
      return active.includes(desired as any) ? (desired as any) : fallback;
    }
    return fallback;
  }

  @Get('providers')
  @ApiOperation({ summary: 'List active payment providers' })
  async listPaymentProviders() {
    const [activeSetting, defaultSetting] = await this.prisma.$transaction([
      this.prisma.siteSetting.findUnique({
        where: { key: 'PAYMENT_ACTIVE_PROVIDERS' },
        select: { value: true },
      }),
      this.prisma.siteSetting.findUnique({
        where: { key: 'PAYMENT_DEFAULT_PROVIDER' },
        select: { value: true },
      }),
    ]);

    const activeProviders = this.parseActiveProviders(activeSetting?.value);
    const defaultProvider = this.normalizeDefaultProvider(
      activeProviders,
      defaultSetting?.value,
    );

    const snappSettings = await this.snappPay.getSettings();

    return {
      options: this.providerOptions,
      activeProviders,
      defaultProvider,
      snappPay: { enabled: snappSettings.enabled },
    };
  }

  private hasPermission(user: any, permission: string) {
    return (
      Array.isArray(user?.permissions) && user.permissions.includes(permission)
    );
  }

  private canReadAllPayments(user: any) {
    return (
      user?.role === 'ADMIN' ||
      (user?.role === 'OPERATOR' && this.hasPermission(user, 'ORDERS_READ'))
    );
  }

  private toNumber(value: any): number {
    if (typeof value === 'number') return value;
    if (typeof value === 'string') {
      const n = Number(value);
      return Number.isFinite(n) ? n : 0;
    }
    if (value && typeof value.toNumber === 'function') {
      const n = value.toNumber();
      return Number.isFinite(n) ? n : 0;
    }
    const n = Number(value);
    return Number.isFinite(n) ? n : 0;
  }

  @Get('transactions')
  @UseGuards(AuthGuard('jwt'))
  @ApiBearerAuth()
  @ApiOperation({ summary: 'List payment transactions' })
  async listTransactions(
    @Req() req: any,
    @Query() pagination: PaginationDto,
    @Query('userId') userId?: string,
  ) {
    const page = pagination.page ?? 1;
    const limit = pagination.limit ?? 10;
    const skip = (page - 1) * limit;

    const where: any = { isDeleted: false };
    if (!this.canReadAllPayments(req.user)) {
      where.order = { is: { userId: req.user.id, isDeleted: false } };
    } else if (userId) {
      where.order = { is: { userId, isDeleted: false } };
    } else {
      where.order = { is: { isDeleted: false } };
    }

    const [total, data] = await this.prisma.$transaction([
      this.prisma.paymentTransaction.count({ where }),
      this.prisma.paymentTransaction.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip,
        take: limit,
        select: {
          id: true,
          provider: true,
          status: true,
          amount: true,
          authority: true,
          refId: true,
          gatewayTransactionId: true,
          gatewayStatus: true,
          createdAt: true,
          verifiedAt: true,
          order: {
            select: {
              id: true,
              orderCode: true,
              userId: true,
            },
          },
        },
      }),
    ]);

    return {
      data: data.map((tx) => ({
        id: tx.id,
        provider: tx.provider,
        status: tx.status,
        amount: this.toNumber(tx.amount),
        authority: tx.authority,
        refId: tx.refId,
        gatewayTransactionId: tx.gatewayTransactionId,
        gatewayStatus: tx.gatewayStatus,
        createdAt: tx.createdAt,
        verifiedAt: tx.verifiedAt,
        order: tx.order,
      })),
      meta: {
        total,
        page,
        limit,
        lastPage: Math.ceil(total / limit),
      },
    };
  }

  @Get('zarinpal/callback')
  @ApiOperation({ summary: 'Zarinpal callback' })
  async zarinpalCallback(
    @Query('Authority') authority: string,
    @Query('Status') status: string,
    @Query('lang') lang: string,
    @Res() res: Response,
  ) {
    return this.bankCallback('ZARINPAL', authority, status === 'OK', lang, res);
  }

  @Get('zibal/callback')
  @ApiOperation({ summary: 'Zibal callback' })
  async zibalCallback(
    @Query('trackId') trackId: string,
    @Query('success') success: string,
    @Query('status') status: string,
    @Query('orderId') _orderId: string,
    @Query('lang') lang: string,
    @Res() res: Response,
  ) {
    return this.bankCallback(
      'ZIBAL',
      trackId,
      success === '1' && status === '2',
      lang,
      res,
    );
  }

  private async bankCallback(
    provider: 'ZIBAL' | 'ZARINPAL',
    authority: string,
    success: boolean,
    lang: string,
    res: Response,
  ) {
    const base =
      (process.env.FRONTEND_URL ?? 'http://localhost:3000') +
      '/' +
      (lang === 'en' ? 'en' : 'fa') +
      '/payment/';
    if (typeof authority !== 'string' || !authority.trim())
      return res.redirect(base + 'failed');
    const claim = await this.prisma.$transaction(async (tx) => {
      const lookup = await tx.paymentTransaction.findFirst({
        where: { provider, authority, isDeleted: false },
      });
      if (!lookup) return null;
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${orderSettleLockKey(lookup.orderId)}))`;
      const current = await tx.paymentTransaction.findUniqueOrThrow({
        where: { id: lookup.id },
        include: { order: true },
      });
      const code = current.order.orderCode || current.orderId;
      if (
        current.status === 'PAID' ||
        current.order.paymentStatus === 'PAID' ||
        current.retryAt
      ) {
        return { code, id: null };
      }
      if (!success) {
        await this.orderReservation.releaseOrder(tx, current.orderId, true);
        return { code, id: null };
      }
      await tx.paymentTransaction.update({
        where: { id: current.id },
        data: {
          gatewayStatus: 'CALLBACK_RECEIVED',
          retryAt: new Date(Date.now() + 60000),
        },
      });
      return { code, id: current.id };
    });
    if (!claim) return res.redirect(base + 'failed');
    if (claim.id) await this.recoverPayment(claim.id);
    return res.redirect(base + 'result/' + encodeURIComponent(claim.code));
  }

  // A persisted lease lets another instance resume after a crash without
  // keeping a database connection open while waiting for the provider.
  @Cron('*/15 * * * * *')
  async retryPayments() {
    const due = await this.prisma.paymentTransaction.findMany({
      where: {
        isDeleted: false,
        status: { not: 'PAID' },
        retryAt: { lte: new Date() },
      },
      select: { id: true, retryAt: true },
      orderBy: { retryAt: 'asc' },
      take: 5,
    });
    await Promise.all(
      due.map(async ({ id, retryAt }) => {
        const claim = await this.prisma.paymentTransaction.updateMany({
          where: { id, retryAt, status: { not: 'PAID' } },
          data: { retryAt: new Date(Date.now() + 120000) },
        });
        if (claim.count) await this.recoverPayment(id);
      }),
    );
  }

  private async recoverPayment(id: string) {
    const current = await this.prisma.paymentTransaction.findUnique({
      where: { id },
    });
    if (!current?.authority || current.status === 'PAID') return;
    const authority = current.authority;
    try {
      let refId = current.refId;
      if (current.provider === 'SNAPPPAY') {
        const { status } = await this.snappPay.getStatus(authority);
        if (status === 'CANCEL' || status === 'REVERT') {
          await this.failSnappAttempt(id, status);
          return;
        }
        if (status === 'PENDING' && current.gatewayStatus === 'CALLBACK_OK') {
          await this.snappPay.verifyAndSettle(authority);
        } else if (status === 'VERIFY') await this.snappPay.settleVerified(authority);
        else if (status !== 'SETTLE') return;
      } else if (!refId) {
        const verified =
          current.provider === 'ZIBAL'
            ? await this.paymentService.verifyZibalPayment({
                trackId: authority,
              })
            : await this.paymentService.verifyZarinpalPayment({
                authority,
                amountToman: Math.round(Number(current.amount)),
              });
        refId = verified.refId;
        await this.prisma.paymentTransaction.updateMany({
          where: { id, status: { not: 'PAID' } },
          data: { refId, gatewayStatus: 'VERIFIED' },
        });
      }
      const finalized = await this.finalizePaid(id, refId);
      if (finalized.paid) this.runPaidHooks(finalized.paid);
    } catch (error) {
      this.logger.error(
        'Payment ' + id + ' needs reconciliation: ' + (error as Error).message,
      );
    }
  }

  private runPaidHooks(paid: {
    orderId: string;
    userId: string;
    customerMobile?: string;
    discountCode: string | null;
    orderCode: string;
    payableAmount: number;
  }) {
    void this.notifyOrderPaid(
      paid.orderId,
      paid.customerMobile,
      paid.orderCode,
      paid.payableAmount,
      paid.discountCode,
    );
    void this.grantCashbackForOrder(paid.orderId);
    void this.evaluateCouponTriggersForOrder(paid.orderId);
    void this.grantReferralCashbackForOrder(paid.orderId);
    void this.notifyNextWelcomeTier(paid.userId, paid.customerMobile);
  }

  private canWritePayments(user: any) {
    return (
      user?.role === 'ADMIN' ||
      (user?.role === 'OPERATOR' && this.hasPermission(user, 'ORDERS_WRITE'))
    );
  }

  private async finalizePaid(
    paymentTransactionId: string,
    verifiedRef?: string | null,
  ) {
    return this.prisma.$transaction(
      async (tx) => {
        const lookup = await tx.paymentTransaction.findUnique({
          where: { id: paymentTransactionId },
          select: { orderId: true },
        });
        if (!lookup) return { orderCode: null as string | null, paid: null };

        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${orderSettleLockKey(lookup.orderId)}))`;

        const current = await tx.paymentTransaction.findUnique({
          where: { id: paymentTransactionId },
          include: {
            order: { include: { user: { select: { mobile: true } } } },
          },
        });
        if (!current) return { orderCode: null as string | null, paid: null };

        const orderId = current.orderId;
        const orderCode = current.order?.orderCode || orderId;

        if (
          current.status === 'PAID' ||
          current.order?.paymentStatus === 'PAID'
        ) {
          return { orderCode, paid: null };
        }

        const refId =
          verifiedRef ??
          current.gatewayTransactionId ??
          current.authority ??
          null;
        const paidData = {
          status: 'PAID' as const,
          refId,
          retryAt: null,
          gatewayStatus:
            current.provider === 'SNAPPPAY' ? 'SETTLE' : 'VERIFIED',
          verifiedAt: new Date(),
        };

        const txUpdate = await tx.paymentTransaction.updateMany({
          where: { id: current.id, status: 'INITIATED' },
          data: paidData,
        });
        const orderUpdate = await tx.order.updateMany({
          where: { id: orderId, paymentStatus: 'PENDING' },
          data: {
            paymentStatus: 'PAID',
            orderStatus: 'PAID',
            paidAt: new Date(),
          },
        });

        let settled = txUpdate.count > 0 && orderUpdate.count > 0;

        if (!settled) {
          const resurrection =
            await this.orderReservation.confirmPaidAfterRelease(tx, orderId);
          if (resurrection.resurrected) {
            await tx.paymentTransaction.updateMany({
              where: { id: current.id },
              data: paidData,
            });
            await tx.order.updateMany({
              where: { id: orderId },
              data: {
                paymentStatus: 'PAID',
                orderStatus: 'PAID',
                paidAt: new Date(),
              },
            });
            settled = true;
            if (resurrection.stockShortages.length > 0) {
              this.logger.error(
                `Order ${orderCode} paid after being released early (variants short on stock: ${resurrection.stockShortages.join(', ')}) — needs manual stock review`,
              );
            } else {
              this.logger.warn(
                `Order ${orderCode} paid after being released early by the reservation sweeper — resurrected successfully`,
              );
            }
          } else {
            this.logger.error(
              `Order ${orderCode}: gateway settled (txn ${refId}) but the order could not be settled or resurrected — needs manual reconciliation`,
            );
          }
        }

        if (settled && current.provider === 'SNAPPPAY') {
          await captureSnappFinance(tx, `order:${orderId}`, new Date());
        }

        return {
          orderCode,
          paid: settled
            ? {
                orderId,
                userId: current.order!.userId,
                customerMobile: current.order?.user?.mobile,
                discountCode: current.order?.discountCode ?? null,
                orderCode,
                payableAmount: Math.round(Number(current.amount)),
              }
            : null,
        };
      },
      { timeout: 15_000 },
    );
  }

  /** Abandon a Snapp Pay attempt that did not go through: free stock + put the basket back. */
  private async failSnappAttempt(
    paymentTransactionId: string,
    gatewayStatus: string,
  ) {
    await this.prisma.$transaction(async (tx) => {
      const current = await tx.paymentTransaction.findUnique({
        where: { id: paymentTransactionId },
        include: { order: { select: { id: true, userId: true } } },
      });
      if (!current?.order) return;
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${orderSettleLockKey(current.orderId)}))`;
      await this.orderReservation.releaseOrder(tx, current.orderId, true);
      await tx.paymentTransaction.updateMany({
        where: { id: paymentTransactionId, status: { not: 'PAID' } },
        data: { gatewayStatus, retryAt: null },
      });
    });
  }

  @Post('snapppay/callback')
  @ApiOperation({
    summary: 'Snapp Pay return URL (form POST: transactionId, state, amount)',
  })
  async snappPayCallback(
    @Body()
    body: { transactionId?: string; state?: string; amount?: string | number },
    @Query('lang') lang: string,
    @Res() res: Response,
  ) {
    const frontendUrl = process.env.FRONTEND_URL ?? 'http://localhost:3000';
    const language = lang || 'fa';
    const rawTransactionId = String(body?.transactionId ?? '').trim();
    const failedUrl = `${frontendUrl}/${language}/payment/failed${
      rawTransactionId
        ? `?transactionId=${encodeURIComponent(rawTransactionId)}`
        : ''
    }`;
    const resultUrl = (orderCode: string) =>
      `${frontendUrl}/${language}/payment/result/${encodeURIComponent(orderCode)}`;
    // Snapp Pay POSTs the browser here; 303 turns the follow-up into a GET.
    const redirect = (url: string) => res.redirect(303, url);

    const transactionId = String(body?.transactionId ?? '').trim();
    if (!transactionId) return redirect(failedUrl);

    // Phase 1 — claim the callback (once) under lock; no gateway I/O in here.
    const claim = await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`snapppay-callback:${transactionId}`}))`;

      const current = await tx.paymentTransaction.findFirst({
        where: {
          gatewayTransactionId: transactionId,
          provider: 'SNAPPPAY',
          isDeleted: false,
        },
        include: { order: { select: { orderCode: true } } },
      });
      if (!current) return { kind: 'missing' as const };

      const orderCode = current.order?.orderCode || current.orderId;
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${orderSettleLockKey(current.orderId)}))`;
      if (current.status === 'PAID') {
        return { kind: 'done' as const, orderCode };
      }
      // Snapp says verify must be called a single time, even if the return
      // URL is hit repeatedly — only the first callback gets to claim it.
      const claimed = await tx.paymentTransaction.updateMany({
        where: { id: current.id, status: { not: 'PAID' }, gatewayStatus: null },
        data: {
          gatewayStatus:
            String(body?.state ?? '').toUpperCase() === 'OK'
              ? 'CALLBACK_OK'
              : 'CALLBACK_RECEIVED',
          retryAt: new Date(Date.now() + 300000),
        },
      });
      if (claimed.count === 0) {
        return { kind: 'done' as const, orderCode };
      }
      return {
        kind: 'claimed' as const,
        orderCode,
        paymentTransactionId: current.id,
        paymentToken: current.authority,
      };
    });

    if (claim.kind === 'missing') return redirect(failedUrl);
    if (claim.kind === 'done') return redirect(resultUrl(claim.orderCode));
    if (!claim.paymentToken) {
      await this.failSnappAttempt(claim.paymentTransactionId, 'NO_TOKEN');
      return redirect(resultUrl(claim.orderCode));
    }

    if (String(body?.state ?? '').toUpperCase() !== 'OK') {
      await this.recoverPayment(claim.paymentTransactionId);
      return redirect(resultUrl(claim.orderCode));
    }
    try {
      await this.snappPay.verifyAndSettle(claim.paymentToken);
    } catch {
      await this.recoverPayment(claim.paymentTransactionId);
      return redirect(resultUrl(claim.orderCode));
    }
    const finalized = await this.finalizePaid(claim.paymentTransactionId);
    if (finalized.paid) this.runPaidHooks(finalized.paid);
    return redirect(resultUrl(finalized.orderCode ?? claim.orderCode));
  }

  /**
   * Admin: re-sync a Snapp Pay transaction with Snapp's side. Covers the
   * cases the callback cannot: customer paid but never came back, or settle
   * failed after verify.
   */
  @Post('snapppay/:paymentTransactionId/reconcile')
  @UseGuards(AuthGuard('jwt'))
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Admin: reconcile a Snapp Pay transaction with Snapp',
  })
  async reconcileSnappPay(
    @Req() req: any,
    @Param('paymentTransactionId') paymentTransactionId: string,
  ) {
    if (!this.canWritePayments(req.user)) throw new ForbiddenException();

    const current = await this.prisma.paymentTransaction.findFirst({
      where: {
        id: paymentTransactionId,
        provider: 'SNAPPPAY',
        isDeleted: false,
      },
      select: { id: true, authority: true, status: true },
    });
    if (!current?.authority) {
      throw new BadRequestException('تراکنش اسنپ‌پی پیدا نشد');
    }

    const status = await this.snappPay.getStatus(current.authority);
    let remote = status.status;

    if (current.status !== 'PAID') {
      if (remote === 'PENDING') {
        await this.snappPay.verifyAndSettle(current.authority);
        remote = 'SETTLE';
      } else if (remote === 'VERIFY') {
        await this.snappPay.settleVerified(current.authority);
        remote = 'SETTLE';
      }

      if (remote === 'SETTLE') {
        const finalized = await this.finalizePaid(current.id);
        if (finalized.paid) this.runPaidHooks(finalized.paid);
        return { status: remote, finalized: true };
      }

      if (remote === 'CANCEL' || remote === 'REVERT') {
        await this.failSnappAttempt(current.id, remote);
      }
      return { status: remote, finalized: false };
    }

    await this.prisma.paymentTransaction.update({
      where: { id: current.id },
      data: { gatewayStatus: remote },
    });
    return { status: remote, finalized: false };
  }
}
