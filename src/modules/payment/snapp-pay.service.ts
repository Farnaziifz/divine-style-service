import { mockPaymentsEnabled } from './payment-mode';
import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { randomInt } from 'crypto';
import { PrismaService } from '../shared/prisma/prisma.service';

/** Keys stored in SiteSetting — everything an admin may change without a deploy. */
export const SNAPPPAY_SETTING_KEYS = {
  enabled: 'SNAPPPAY_ENABLED',
  commissionType: 'SNAPPPAY_COMMISSION_TYPE',
} as const;

export const SNAPPPAY_DEFAULT_COMMISSION_TYPE = 100;

export type SnappPaySettings = {
  enabled: boolean;
  commissionType: number;
};

export type SnappPayCartItem = {
  id: number | string;
  name: string;
  category: string;
  count: number;
  /** Unit price, IRR */
  amount: number;
  commissionType: number;
};

export type SnappPayCart = {
  cartId: number | string;
  cartItems: SnappPayCartItem[];
  isShipmentIncluded: boolean;
  isTaxIncluded: boolean;
  shippingAmount: number;
  taxAmount: number;
  totalAmount: number;
};

export type SnappPayOrderPayload = {
  /** Total payable through Snapp Pay, IRR */
  amount: number;
  cartList: SnappPayCart[];
  discountAmount: number;
  externalSourceAmount: number;
};

export type SnappPayStatus =
  | 'SETTLE'
  | 'CANCEL'
  | 'VERIFY'
  | 'PENDING'
  | 'REVERT'
  | string;

const REQUEST_TIMEOUT_MS = 15_000;
// Snapp Pay docs: give verify a 30s timeout, then fall back to Get Payment Status.
const VERIFY_TIMEOUT_MS = 30_000;

@Injectable()
export class SnappPayService {
  private readonly logger = new Logger(SnappPayService.name);

  constructor(private readonly prisma: PrismaService) {}

  // ---------------------------------------------------------------- config

  isMockMode() {
    return mockPaymentsEnabled();
  }

  /** Which env vars are present — surfaced in the admin panel (never their values). */
  getConfigStatus() {
    const has = (k: string) => Boolean(process.env[k]?.trim());
    const baseUrl = this.baseUrl();
    return {
      mode: this.isMockMode() ? 'mock' : 'real',
      baseUrl,
      isStaging: /staging/i.test(baseUrl),
      credentials: {
        SNAPPPAY_BASE_URL: has('SNAPPPAY_BASE_URL'),
        SNAPPPAY_CLIENT_ID: has('SNAPPPAY_CLIENT_ID'),
        SNAPPPAY_CLIENT_SECRET: has('SNAPPPAY_CLIENT_SECRET'),
        SNAPPPAY_USERNAME: has('SNAPPPAY_USERNAME'),
        SNAPPPAY_PASSWORD: has('SNAPPPAY_PASSWORD'),
      },
      callbackUrl: this.getCallbackUrl(),
    };
  }

  /** Use the same registered return URL for checkout and admin diagnostics. */
  getCallbackUrl(): string {
    const explicit = process.env.SNAPPPAY_RETURN_URL?.trim();
    if (explicit) return explicit;
    const backendUrl = (process.env.BACKEND_URL?.trim() || 'http://localhost:3005').replace(/\/+$/, '');
    return `${backendUrl}/payments/snapppay/callback`;
  }

  isConfigured() {
    const c = this.getConfigStatus().credentials;
    return (
      c.SNAPPPAY_BASE_URL &&
      c.SNAPPPAY_CLIENT_ID &&
      c.SNAPPPAY_CLIENT_SECRET &&
      c.SNAPPPAY_USERNAME &&
      c.SNAPPPAY_PASSWORD
    );
  }

  private baseUrl() {
    return (
      process.env.SNAPPPAY_BASE_URL?.trim().replace(/\/+$/, '') ||
      'https://fms-gateway-staging.apps.public.okd4.teh-1.snappcloud.io'
    );
  }

  async getSettings(): Promise<SnappPaySettings> {
    const rows = await this.prisma.siteSetting.findMany({
      where: { key: { in: Object.values(SNAPPPAY_SETTING_KEYS) } },
      select: { key: true, value: true },
    });
    const map = new Map(rows.map((r) => [r.key, r.value]));

    const commission = Number(map.get(SNAPPPAY_SETTING_KEYS.commissionType));
    return {
      enabled: map.get(SNAPPPAY_SETTING_KEYS.enabled) === 'true',
      commissionType:
        Number.isInteger(commission) && commission > 0
          ? commission
          : SNAPPPAY_DEFAULT_COMMISSION_TYPE,
    };
  }

  async saveSettings(next: SnappPaySettings): Promise<SnappPaySettings> {
    const upsert = (key: string, value: string) =>
      this.prisma.siteSetting.upsert({
        where: { key },
        create: { key, value },
        update: { value },
      });
    await this.prisma.$transaction([
      upsert(SNAPPPAY_SETTING_KEYS.enabled, String(next.enabled)),
      upsert(SNAPPPAY_SETTING_KEYS.commissionType, String(next.commissionType)),
    ]);
    return this.getSettings();
  }

  // ------------------------------------------------------------------ http

  private tokenCache: { token: string; expiresAt: number } | null = null;
  private tokenInflight: Promise<string> | null = null;

  /**
   * Snapp Pay access tokens live ~1h. Requesting a fresh token on every call
   * (each checkout keystroke re-asks eligibility) got the token endpoint to
   * reject us intermittently, so keep the token until shortly before it
   * expires, share one in-flight request between concurrent callers, and
   * drop it when Snapp answers 401 (see `call`).
   */
  private async getAccessToken(forceNew = false): Promise<string> {
    if (!forceNew && this.tokenCache && this.tokenCache.expiresAt > Date.now()) {
      return this.tokenCache.token;
    }
    if (this.tokenInflight) return this.tokenInflight;
    this.tokenInflight = this.requestNewAccessToken()
      .then(({ token, expiresInSec }) => {
        // Refresh 2 min early; never trust more than 50 min.
        const ttlMs = Math.min(Math.max(expiresInSec - 120, 0), 3000) * 1000;
        this.tokenCache = { token, expiresAt: Date.now() + ttlMs };
        return token;
      })
      .finally(() => {
        this.tokenInflight = null;
      });
    return this.tokenInflight;
  }

  private async requestNewAccessToken(): Promise<{ token: string; expiresInSec: number }> {
    const clientId = process.env.SNAPPPAY_CLIENT_ID?.trim();
    const clientSecret = process.env.SNAPPPAY_CLIENT_SECRET?.trim();
    const username = process.env.SNAPPPAY_USERNAME?.trim();
    const password = process.env.SNAPPPAY_PASSWORD?.trim();
    if (!clientId || !clientSecret || !username || !password) {
      throw new BadRequestException('اطلاعات اتصال اسنپ‌پی روی سرور تنظیم نشده است');
    }

    const body = new URLSearchParams({
      grant_type: 'password',
      scope: 'online-merchant',
      username,
      password,
    });
    const res = await this.timedFetch(`${this.baseUrl()}/api/online/v1/oauth/token`, {
      method: 'POST',
      headers: {
        Authorization: `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString('base64')}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: body.toString(),
    });
    const json: any = await res.json().catch(() => null);
    const token = json?.access_token;
    if (!res.ok || !token) {
      this.logger.error(`Snapp Pay auth failed (${res.status}): ${JSON.stringify(json)}`);
      throw new BadRequestException(
        this.describeAuthFailure(res.status, json) ?? 'احراز هویت اسنپ‌پی ناموفق بود',
      );
    }
    const expiresIn = Number(json?.expires_in);
    return { token: String(token), expiresInSec: Number.isFinite(expiresIn) && expiresIn > 0 ? expiresIn : 1800 };
  }

  private describeAuthFailure(status: number, json: any): string | null {
    if (status === 403 || /access denied/i.test(JSON.stringify(json ?? ''))) {
      return 'Access Denied — احتمالاً IP سرور در اسنپ‌پی وایت‌لیست نشده است';
    }
    if (status === 401) {
      return 'Unauthorized — Client ID/Secret یا نام‌کاربری/رمز اسنپ‌پی اشتباه است';
    }
    return null;
  }

  private async timedFetch(
    url: string,
    init: RequestInit,
    timeoutMs = REQUEST_TIMEOUT_MS,
  ) {
    return fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
  }

  private async call<T = any>(
    method: 'GET' | 'POST',
    path: string,
    opts: {
      body?: unknown;
      query?: Record<string, string>;
      timeoutMs?: number;
      /** Irreversible calls (cancel/update): only an explicit `successful: true` counts. */
      requireSuccess?: boolean;
      /** Sanitized diagnostics for failed payment-token requests only. */
      supportDiagnostics?: boolean;
    } = {},
  ): Promise<T> {
    const qs = opts.query ? `?${new URLSearchParams(opts.query).toString()}` : '';
    const send = async (token: string) =>
      this.timedFetch(
        `${this.baseUrl()}${path}${qs}`,
        {
          method,
          headers: {
            Authorization: `Bearer ${token}`,
            ...(opts.body ? { 'Content-Type': 'application/json' } : {}),
          },
          body: opts.body ? JSON.stringify(opts.body) : undefined,
        },
        opts.timeoutMs,
      );
    let res = await send(await this.getAccessToken());
    if (res.status === 401) {
      // Cached token was revoked/expired early — get a new one and retry once.
      this.tokenCache = null;
      res = await send(await this.getAccessToken(true));
    }
    const json: any = await res.json().catch(() => null);
    if (
      !res.ok ||
      json?.successful === false ||
      (opts.requireSuccess && json?.successful !== true)
    ) {
      const message =
        json?.errorData?.message ||
        json?.message ||
        `Snapp Pay request failed (${res.status})`;
      this.logger.warn(`Snapp Pay ${path} -> ${res.status}: ${JSON.stringify(redactSnappDiagnostics(json))}`);
      const diagnostics = opts.supportDiagnostics
        ? {
            timestamp: new Date().toISOString(),
            request: {
              method,
              url: `${this.baseUrl()}${path}${qs}`,
              headers: { 'Content-Type': 'application/json', Authorization: '[REDACTED]' },
              body: redactSnappDiagnostics(opts.body),
            },
            response: {
              status: res.status,
              body: redactSnappDiagnostics(json),
            },
          }
        : undefined;
      throw new SnappPayApiError(String(message), json?.errorData?.errorCode ?? res.status, diagnostics);
    }
    return json?.response as T;
  }

  // ------------------------------------------------------------------- api

  /** Proves credentials + IP whitelist work — used by the admin "test connection" button. */
  async testConnection() {
    if (this.isMockMode()) return { ok: true, mock: true };
    await this.getAccessToken(true);
    return { ok: true, mock: false };
  }

  async checkEligibility(params: {
    amountRial: number;
  }): Promise<{ eligible: boolean; title_message?: string; description?: string }> {
    if (this.isMockMode()) {
      const eligible = params.amountRial >= 400_000 && params.amountRial <= 100_000_000;
      return {
        eligible,
        title_message: 'پرداخت اقساطی با اسنپ‌پی (تست)',
        description: 'حالت تست — پرداخت واقعی انجام نمی‌شود',
      };
    }
    // Snapp Pay support asked us never to send paymentMethodTypes.
    return this.call('GET', '/api/online/offer/v1/eligible', {
      query: { amount: String(params.amountRial) },
    });
  }

  async requestPaymentToken(params: {
    payload: SnappPayOrderPayload;
    mobile: string;
    returnURL: string;
    transactionId: string;
  }): Promise<{ paymentToken: string; paymentPageUrl: string | null; isMock: boolean }> {
    if (this.isMockMode()) {
      return {
        paymentToken: `MOCK-SNAPP-${params.transactionId}`,
        paymentPageUrl: null,
        isMock: true,
      };
    }
    const res = await this.call<{ paymentToken: string; paymentPageUrl: string }>(
      'POST',
      '/api/online/payment/v1/token',
      {
        supportDiagnostics: true,
        body: {
          ...params.payload,
          mobile: params.mobile,
          returnURL: params.returnURL,
          transactionId: params.transactionId,
          // forcedPaymentMethodTypes is intentionally never sent (Snapp Pay support).
        },
      },
    );
    if (!res?.paymentToken || !res?.paymentPageUrl) {
      throw new BadRequestException('پاسخ نامعتبر از اسنپ‌پی');
    }
    return { ...res, isMock: false };
  }

  async verify(paymentToken: string): Promise<void> {
    if (this.isMockMode()) return;
    await this.call('POST', '/api/online/payment/v1/verify', {
      body: { paymentToken },
      timeoutMs: VERIFY_TIMEOUT_MS,
      requireSuccess: true,
    });
  }

  async settle(paymentToken: string): Promise<void> {
    if (this.isMockMode()) return;
    await this.call('POST', '/api/online/payment/v1/settle', {
      body: { paymentToken },
      requireSuccess: true,
    });
  }

  async getStatus(paymentToken: string): Promise<{
    transactionId: string;
    status: SnappPayStatus;
    amount?: number;
  }> {
    if (this.isMockMode()) {
      return { transactionId: paymentToken, status: 'SETTLE' };
    }
    return this.call('GET', '/api/online/payment/v1/status', {
      query: { paymentToken },
    });
  }

  async cancel(paymentToken: string): Promise<void> {
    if (this.isMockMode()) return;
    const res = await this.call<{ transactionId?: string }>(
      'POST',
      '/api/online/payment/v1/cancel',
      { body: { paymentToken }, requireSuccess: true },
    );
    this.logger.log(`Snapp Pay cancel ok: ${JSON.stringify(res)}`);
  }

  async update(
    paymentToken: string,
    payload: SnappPayOrderPayload,
    mobile: string,
  ): Promise<void> {
    if (this.isMockMode()) return;
    const res = await this.call('POST', '/api/online/payment/v1/update', {
      body: { ...payload, mobile, paymentToken },
      requireSuccess: true,
    });
    this.logger.log(`Snapp Pay update ok: ${JSON.stringify(res)}`);
  }

  /**
   * Verify -> settle with the recovery rules from the Snapp Pay docs:
   *  - verify timeout / no answer: ask Get Payment Status — VERIFY => go on to
   *    settle, PENDING => verify again, anything else => failed.
   *  - settle failure / no answer: ask status — VERIFY => settle again,
   *    SETTLE => done.
   * Throws if the purchase cannot be finalised; returns normally only when
   * Snapp reports SETTLE.
   */
  async verifyAndSettle(paymentToken: string): Promise<void> {
    if (this.isMockMode()) return;

    let verified = false;
    for (let attempt = 0; attempt < 3 && !verified; attempt++) {
      try {
        await this.verify(paymentToken);
        verified = true;
        break;
      } catch (err) {
        const status = await this.getStatus(paymentToken).catch(() => null);
        if (status?.status === 'SETTLE') return;
        if (status?.status === 'VERIFY') {
          verified = true;
        } else if (status?.status !== 'PENDING') {
          throw err;
        }
      }
    }
    if (!verified) {
      throw new BadRequestException('تأیید (verify) اسنپ‌پی کامل نشد');
    }

    await this.settleVerified(paymentToken);
  }

  /** Use this for transactions already reported as VERIFY by Get Payment Status. */
  async settleVerified(paymentToken: string): Promise<void> {
    if (this.isMockMode()) return;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        await this.settle(paymentToken);
        return;
      } catch (err) {
        const status = await this.getStatus(paymentToken).catch(() => null);
        if (status?.status === 'SETTLE') return;
        if (status?.status !== 'VERIFY') throw err;
      }
    }
    throw new BadRequestException('تسویه (settle) اسنپ‌پی کامل نشد');
  }

  // --------------------------------------------------------------- helpers

  /** Snapp Pay validates the mobile as `+98` followed by 10 digits (e.g. +989123456789). */
  toSnappMobile(raw: string | undefined | null): string {
    let digits = String(raw ?? '').replace(/\D/g, '');
    if (digits.startsWith('0098')) digits = digits.slice(4);
    else if (digits.startsWith('98')) digits = digits.slice(2);
    else if (digits.startsWith('0')) digits = digits.slice(1);
    if (!/^\d{10}$/.test(digits)) {
      throw new BadRequestException(
        'شماره موبایل حساب شما برای پرداخت اسنپ‌پی معتبر نیست',
      );
    }
    return `+98${digits}`;
  }

  /** 9-digit numeric id: docs require 5–10 digits, unique per purchase. */
  async generateTransactionId(): Promise<string> {
    for (let i = 0; i < 10; i++) {
      const candidate = String(randomInt(100_000_000, 999_999_999));
      const exists = await this.prisma.paymentTransaction.findUnique({
        where: { gatewayTransactionId: candidate },
        select: { id: true },
      });
      if (!exists) return candidate;
    }
    throw new BadRequestException('امکان ساخت شناسهٔ تراکنش نبود، دوباره تلاش کنید');
  }

  /**
   * Builds the cart block Snapp Pay expects from an order.
   *
   * Order of magnitude rules from the docs:
   *   cart total   = Σ(count × item amount) + shipping (when not included)
   *   order amount = Σ cart totals − discountAmount − externalSourceAmount
   *
   * Divine stores Toman; Snapp Pay wants IRR, so everything is ×10. Packaging is
   * folded into shippingAmount, the wallet portion is the "external source".
   */
  buildOrderPayload(
    order: {
      id: string;
      orderCode: string;
      totalAmount: unknown;
      discountAmount: unknown;
      shippingCost: unknown;
      packagingCost: unknown;
      payableAmount: unknown;
      items: Array<{
        id: string;
        title: string;
        quantity: number;
        unitPrice: unknown;
        unitDiscountPrice: unknown;
        categoryTitle?: string | null;
      }>;
    },
    commissionType: number,
  ): SnappPayOrderPayload {
    const rial = (toman: unknown) => Math.round(Number(toman) * 10);

    // Item ids must stay identical between token and update calls, so derive
    // them from the order item uuid instead of the item's position.
    const stableId = (uuid: string) =>
      parseInt(uuid.replace(/-/g, '').slice(0, 8), 16);

    const cartItems: SnappPayCartItem[] = order.items.map((it) => ({
      id: stableId(it.id),
      name: it.title,
      category: it.categoryTitle?.trim() || 'پوشاک',
      count: it.quantity,
      amount: rial(it.unitDiscountPrice ?? it.unitPrice),
      commissionType,
    }));
    const itemsTotal = cartItems.reduce((s, it) => s + it.count * it.amount, 0);
    const shippingAmount = rial(Number(order.shippingCost) + Number(order.packagingCost));
    const cartTotal = itemsTotal + shippingAmount;

    const discountAmount = rial(order.discountAmount);
    // Wallet money applied at checkout isn't stored on the order; it is exactly
    // what is left between the gross total and what the customer still owes.
    const externalSourceAmount = Math.max(
      0,
      cartTotal - discountAmount - rial(order.payableAmount),
    );
    const amount = cartTotal - discountAmount - externalSourceAmount;

    if (amount <= 0) {
      throw new BadRequestException('مبلغ پرداخت اقساطی نامعتبر است');
    }

    return {
      amount,
      discountAmount,
      externalSourceAmount,
      cartList: [
        {
          cartId: Number(order.orderCode.replace(/\D/g, '').slice(-9)) || 1,
          cartItems,
          // Snapp Pay support: always true.
          isShipmentIncluded: true,
          isTaxIncluded: true,
          shippingAmount,
          taxAmount: 0,
          totalAmount: cartTotal,
        },
      ],
    };
  }
}

/** Keep credentials, tokens and customer contact data out of shopper-visible errors. */
function redactSnappDiagnostics(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redactSnappDiagnostics);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, child]) => [
        key,
        /token|secret|password|authorization|cookie|mobile|phone|email|paymentPageUrl/i.test(key)
          ? '[REDACTED]'
          : redactSnappDiagnostics(child),
      ]),
    );
  }
  return value;
}

export class SnappPayApiError extends BadRequestException {
  constructor(
    message: string,
    public readonly errorCode: number | string,
    diagnostics?: unknown,
  ) {
    super(diagnostics
      ? { message, error: 'Bad Request', statusCode: 400, errorCode, snappPay: diagnostics }
      : message);
  }
}
