import { BadRequestException, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { toJalaali, toGregorian, jalaaliMonthLength } from 'jalaali-js';
import { PrismaService } from '../shared/prisma/prisma.service';

export const FINANCE_KEY = 'SNAPPPAY_FINANCE_SETTINGS';
export const DEFAULT_FINANCE = {
  feePercent: 16.6,
  monthOffset: 2,
  paymentDay: 5,
  scheduleConfirmed: false,
};
export const money = (n: number) => Math.round(n * 100) / 100;

export function tehranJalali(date: Date) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Tehran',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date);
  const n = (type: string) => Number(parts.find((p) => p.type === type)?.value);
  return toJalaali(n('year'), n('month'), n('day'));
}

export function expectedSettlement(
  paidAt: Date,
  rule: typeof DEFAULT_FINANCE,
): Date {
  const j = tehranJalali(paidAt);
  const index = j.jy * 12 + j.jm - 1 + rule.monthOffset;
  const year = Math.floor(index / 12),
    month = (index % 12) + 1;
  const g = toGregorian(
    year,
    month,
    Math.min(rule.paymentDay, jalaaliMonthLength(year, month)),
  );
  return new Date(
    `${g.gy}-${String(g.gm).padStart(2, '0')}-${String(g.gd).padStart(2, '0')}T12:00:00+03:30`,
  );
}

export async function financeSettings(
  db: Pick<Prisma.TransactionClient, 'siteSetting'>,
) {
  const row = await db.siteSetting.findUnique({ where: { key: FINANCE_KEY } });
  try {
    return {
      ...DEFAULT_FINANCE,
      ...JSON.parse(row?.value || '{}'),
    } as typeof DEFAULT_FINANCE;
  } catch {
    return { ...DEFAULT_FINANCE };
  }
}

/** Snapshot the contractual rate and due date; never reset actual receipt information. */
export async function captureSnappFinance(
  db: Prisma.TransactionClient,
  sourceKey: string,
  paidAt: Date,
  overrides: {
    feePercent?: number;
    expectedAt?: string;
    reference?: string;
  } = {},
) {
  const settings = await financeSettings(db);
  const existing = await db.snappFinanceRecord.findUnique({
    where: { sourceKey },
  });
  const data = {
    feePercent:
      overrides.feePercent ??
      Number(existing?.feePercent ?? settings.feePercent),
    expectedAt: overrides.expectedAt
      ? new Date(overrides.expectedAt)
      : (existing?.expectedAt ?? expectedSettlement(paidAt, settings)),
    expectedSource: overrides.expectedAt
      ? 'MANUAL'
      : (existing?.expectedSource ??
        (settings.scheduleConfirmed ? 'RULE' : 'ESTIMATE')),
    ...(overrides.reference !== undefined
      ? { reference: overrides.reference }
      : {}),
  };
  return db.snappFinanceRecord.upsert({
    where: { sourceKey },
    create: { sourceKey, ...data },
    update: data,
  });
}

@Injectable()
export class SnappFinanceService {
  constructor(private readonly prisma: PrismaService) {}

  settings() {
    return financeSettings(this.prisma);
  }

  async saveSettings(value: typeof DEFAULT_FINANCE) {
    await this.prisma.siteSetting.upsert({
      where: { key: FINANCE_KEY },
      create: { key: FINANCE_KEY, value: JSON.stringify(value) },
      update: { value: JSON.stringify(value) },
    });
    return value;
  }

  async rows() {
    const [settings, records, orders, offline, packaging, receipts] =
      await Promise.all([
        this.settings(),
        this.prisma.snappFinanceRecord.findMany(),
        this.prisma.order.findMany({
          where: {
            isDeleted: false,
            paymentStatus: 'PAID',
            payments: {
              some: { provider: 'SNAPPPAY', status: 'PAID', isDeleted: false },
            },
          },
          include: {
            items: {
              where: { isDeleted: false },
              include: { product: { select: { costPrice: true } } },
            },
          },
        }),
        this.prisma.offlineSale.findMany({
          where: { isDeleted: false, paymentMethod: 'SNAPPPAY' },
        }),
        this.prisma.siteSetting.findUnique({
          where: { key: 'PACKAGING_COST' },
        }),
        this.prisma.snappFinanceReceipt.findMany({
          where: { isDeleted: false },
          orderBy: { receivedAt: 'asc' },
        }),
      ]);
    const byKey = new Map(records.map((r) => [r.sourceKey, r]));
    const sources = [
      ...orders
        .filter((o) => o.paidAt)
        .map((o) => ({
          sourceKey: `order:${o.id}`,
          source: 'ONLINE',
          canceled: o.orderStatus === 'CANCELED',
          title: o.orderCode,
          paidAt: o.paidAt!,
          grossAmount: o.orderStatus === 'CANCELED' ? 0 : Number(o.payableAmount),
          costs:
            o.items.reduce(
              (s, i) =>
                s + i.quantity * Number(i.costPrice ?? i.product.costPrice),
              0,
            ) +
            Number(o.shippingCost) +
            o.items.reduce((s, i) => s + i.quantity, 0) *
              Number(packaging?.value || 0),
        })),
      ...offline.map((o) => ({
        sourceKey: `offline:${o.id}`,
        source: 'PAYMENT_LINK',
        canceled: false,
        title: o.channel,
        paidAt: o.soldAt,
        grossAmount: Number(o.payableAmount),
        costs: Number(o.costOfGoods) + Number(o.commissionAmount),
      })),
    ];
    return sources.map((s) => {
      const record = byKey.get(s.sourceKey);
      const feePercent = Number(record?.feePercent ?? settings.feePercent);
      const feeAmount = money((s.grossAmount * feePercent) / 100);
      const netReceivable = money(s.grossAmount - feeAmount);
      const received = receipts.filter((r) => r.sourceKey === s.sourceKey);
      const receivedAmount = money(
        received.reduce((sum, r) => sum + Number(r.amount), 0),
      );
      const outstanding = money(Math.max(0, netReceivable - receivedAmount));
      const expectedAt =
        record?.expectedAt ?? expectedSettlement(s.paidAt, settings);
      return {
        ...s,
        feePercent,
        feeAmount,
        netReceivable,
        profit: s.canceled ? 0 : money(netReceivable - s.costs),
        expectedAt,
        expectedSource:
          record?.expectedSource ??
          (settings.scheduleConfirmed ? 'RULE' : 'ESTIMATE'),
        feeEstimated: !record,
        receivedAmount,
        receivedAt: received[received.length - 1]?.receivedAt ?? null,
        receipts: received,
        outstanding,
        difference: money(receivedAmount - netReceivable),
        reference: record?.reference ?? '',
        note: record?.note ?? '',
        status:
          s.canceled ? 'CANCELED' : outstanding <= 0
            ? 'RECEIVED'
            : receivedAmount > 0
              ? 'PARTIAL'
              : expectedAt < new Date()
                ? 'OVERDUE'
                : 'PENDING',
      };
    });
  }

  async report(year: number, month: number) {
    const [rows, settings] = await Promise.all([this.rows(), this.settings()]);
    const inMonth = (date: Date | null) => {
      if (!date) return false;
      const j = tehranJalali(date);
      return j.jy === year && j.jm === month;
    };
    const sold = rows.filter((r) => !r.canceled && inMonth(r.paidAt));
    const due = rows.filter((r) => inMonth(r.expectedAt));
    const receipts = await this.prisma.snappFinanceReceipt.findMany({
      where: { isDeleted: false },
    });
    const receivedAmount = money(
      receipts
        .filter((r) => inMonth(r.receivedAt))
        .reduce((s, r) => s + Number(r.amount), 0),
    );
    const sum = (values: typeof rows, key: keyof (typeof rows)[number]) =>
      money(values.reduce((s, r) => s + Number(r[key] || 0), 0));
    return {
      year,
      month,
      settings,
      sales: {
        count: sold.length,
        grossAmount: sum(sold, 'grossAmount'),
        feeAmount: sum(sold, 'feeAmount'),
        netReceivable: sum(sold, 'netReceivable'),
        profit: sum(sold, 'profit'),
      },
      cashflow: {
        expectedAmount: sum(due, 'netReceivable'),
        outstandingDue: sum(due, 'outstanding'),
        receivedAmount,
        totalOutstanding: sum(rows, 'outstanding'),
      },
      rows: rows
        .filter(
          (r) =>
            inMonth(r.paidAt) ||
            inMonth(r.expectedAt) ||
            r.receipts.some((x) => inMonth(x.receivedAt)),
        )
        .sort((a, b) => a.expectedAt.getTime() - b.expectedAt.getTime()),
    };
  }

  async fees(from: Date, to: Date) {
    const rows = (await this.rows()).filter(
      (r) => !r.canceled && r.paidAt >= from && r.paidAt < to,
    );
    return {
      rows,
      online: money(
        rows
          .filter((r) => r.source === 'ONLINE')
          .reduce((s, r) => s + r.feeAmount, 0),
      ),
      offline: money(
        rows
          .filter((r) => r.source === 'PAYMENT_LINK')
          .reduce((s, r) => s + r.feeAmount, 0),
      ),
    };
  }

  async update(
    sourceKey: string,
    input: {
      feePercent: number;
      expectedAt: string;
      reference?: string;
      note?: string;
    },
    actor: string,
  ) {
    const row = (await this.rows()).find((r) => r.sourceKey === sourceKey);
    if (!row) throw new BadRequestException('معاملهٔ فعال اسنپ‌پی پیدا نشد');
    return this.prisma.$transaction(async (tx) => {
      const record = await tx.snappFinanceRecord.upsert({
        where: { sourceKey },
        create: {
          sourceKey,
          ...input,
          expectedAt: new Date(input.expectedAt),
          expectedSource: 'MANUAL',
          updatedBy: actor,
        },
        update: {
          ...input,
          expectedAt: new Date(input.expectedAt),
          expectedSource: 'MANUAL',
          updatedBy: actor,
        },
      });
      if (row.source === 'PAYMENT_LINK') {
        const fee = money((row.grossAmount * input.feePercent) / 100);
        const sale = await tx.offlineSale.findUniqueOrThrow({
          where: { id: sourceKey.slice('offline:'.length) },
        });
        await tx.offlineSale.update({
          where: { id: sale.id },
          data: {
            snappFeeAmount: fee,
            netAmount:
              Number(sale.payableAmount) - Number(sale.commissionAmount) - fee,
          },
        });
      }
      return record;
    });
  }

  async receive(
    sourceKey: string,
    input: {
      amount: number;
      receivedAt: string;
      reference?: string;
      idempotencyKey: string;
    },
    actor: string,
  ) {
    if (!(await this.rows()).some((r) => r.sourceKey === sourceKey))
      throw new BadRequestException('معامله پیدا نشد');
    if (new Date(input.receivedAt) > new Date())
      throw new BadRequestException('تاریخ دریافت نمی‌تواند آینده باشد');
    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`snapp-receipt:${input.idempotencyKey}`}))`;
      const existing = await tx.snappFinanceReceipt.findUnique({
        where: { idempotencyKey: input.idempotencyKey },
      });
      if (existing) {
        if (
          existing.sourceKey !== sourceKey ||
          Number(existing.amount) !== input.amount ||
          existing.receivedAt.getTime() !==
            new Date(input.receivedAt).getTime() ||
          existing.isDeleted
        )
          throw new BadRequestException(
            'شناسهٔ ثبت واریز قبلاً برای اطلاعات دیگری استفاده شده است',
          );
        return existing;
      }
      return tx.snappFinanceReceipt.create({
        data: {
          ...input,
          sourceKey,
          receivedAt: new Date(input.receivedAt),
          createdBy: actor,
        },
      });
    });
  }

  async removeReceipt(id: string) {
    return this.prisma.snappFinanceReceipt.update({
      where: { id },
      data: { isDeleted: true },
    });
  }
}
