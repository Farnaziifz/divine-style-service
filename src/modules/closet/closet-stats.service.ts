import { Injectable } from '@nestjs/common';
import { PrismaService } from '../shared/prisma/prisma.service';
import { ClosetItemsService } from './closet-items.service';

const UNWORN_AFTER_DAYS = 30;

@Injectable()
export class ClosetStatsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly items: ClosetItemsService,
  ) {}

  async forUser(userId: string) {
    const base = { userId, isDeleted: false };
    const staleBefore = new Date(Date.now() - UNWORN_AFTER_DAYS * 86_400_000);

    const [total, favorites, byCategory, value, unworn, topWorn, colorRows, outfits, pending] =
      await Promise.all([
        this.prisma.closetItem.count({ where: base }),
        this.prisma.closetItem.count({ where: { ...base, isFavorite: true } }),
        this.prisma.closetItem.groupBy({ by: ['category'], where: base, _count: { _all: true } }),
        this.prisma.closetItem.aggregate({ where: base, _sum: { purchasePrice: true } }),
        // «فراموش‌شده‌ها»: هرگز نپوشیده و بیش از ۳۰ روز در کمد
        this.prisma.closetItem.findMany({
          where: { ...base, wearCount: 0, createdAt: { lt: staleBefore } },
          orderBy: { createdAt: 'asc' },
          take: 6,
        }),
        this.prisma.closetItem.findMany({
          where: { ...base, wearCount: { gt: 0 } },
          orderBy: [{ wearCount: 'desc' }, { lastWornAt: 'desc' }],
          take: 5,
        }),
        this.prisma.$queryRaw<{ color: string; count: bigint }[]>`
          SELECT c AS color, COUNT(*) AS count
          FROM "ClosetItem", unnest("colors") AS c
          WHERE "userId" = ${userId}::uuid AND "isDeleted" = false
          GROUP BY c ORDER BY count DESC LIMIT 8`,
        this.prisma.closetOutfit.count({ where: base }),
        this.prisma.closetItem.count({
          where: { ...base, imageStatus: { in: ['PENDING', 'PROCESSING'] } },
        }),
      ]);

    const unwornCount = await this.prisma.closetItem.count({
      where: { ...base, wearCount: 0, createdAt: { lt: staleBefore } },
    });

    return {
      totalItems: total,
      favorites,
      outfits,
      processing: pending,
      totalValue: value._sum.purchasePrice ?? 0,
      unwornCount,
      unwornAfterDays: UNWORN_AFTER_DAYS,
      byCategory: byCategory.map((r) => ({ category: r.category, count: r._count._all })),
      topColors: colorRows.map((r) => ({ color: r.color, count: Number(r.count) })),
      mostWorn: topWorn.map((i) => this.items.toView(i)),
      forgotten: unworn.map((i) => this.items.toView(i)),
    };
  }
}
