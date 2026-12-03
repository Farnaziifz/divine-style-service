import { Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../shared/prisma/prisma.service';
import { MinioService } from '../shared/minio/minio.service';
import { ClosetItemsService } from './closet-items.service';
import { ClosetSettingsService } from './closet-settings.service';
import {
  AdminClosetItemsQueryDto,
  AdminClosetUsersQueryDto,
  UpdateClosetSettingsDto,
} from './dtos/admin.dto';

const num = (v: bigint | number | null | undefined) => Number(v ?? 0);

@Injectable()
export class ClosetAdminService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly minio: MinioService,
    private readonly items: ClosetItemsService,
    private readonly settings: ClosetSettingsService,
  ) {}

  async overview(days: number) {
    const since = new Date(Date.now() - days * 86_400_000);

    const [
      totalUsers,
      usersWithCloset,
      totalItems,
      itemsInRange,
      newClosetUsersInRange,
      outfits,
      calendarEntries,
      wornEntries,
      aiTagged,
      byStatus,
      bySource,
      byCategory,
      avgProc,
      daily,
      dailyClosetUsers,
      colors,
      brands,
      distribution,
      signups,
      signupsDaily,
      topUsers,
    ] = await Promise.all([
      this.prisma.user.count({ where: { isDeleted: false } }),
      this.prisma.closetItem
        .groupBy({ by: ['userId'], where: { isDeleted: false } })
        .then((r) => r.length),
      this.prisma.closetItem.count({ where: { isDeleted: false } }),
      this.prisma.closetItem.count({ where: { isDeleted: false, createdAt: { gte: since } } }),
      this.prisma.$queryRaw<{ n: bigint }[]>`
        SELECT COUNT(*) AS n FROM (
          SELECT "userId", MIN("createdAt") AS first_at FROM "ClosetItem" GROUP BY "userId"
        ) t WHERE first_at >= ${since}`,
      this.prisma.closetOutfit.count({ where: { isDeleted: false } }),
      this.prisma.closetCalendarEntry.count(),
      this.prisma.closetCalendarEntry.count({ where: { status: 'WORN' } }),
      this.prisma.closetItem.count({ where: { isDeleted: false, aiTagged: true } }),
      this.prisma.closetItem.groupBy({
        by: ['imageStatus'],
        where: { isDeleted: false },
        _count: { _all: true },
      }),
      this.prisma.closetItem.groupBy({
        by: ['source'],
        where: { isDeleted: false },
        _count: { _all: true },
      }),
      this.prisma.closetItem.groupBy({
        by: ['category'],
        where: { isDeleted: false },
        _count: { _all: true },
      }),
      this.prisma.$queryRaw<{ avg: number | null }[]>`
        SELECT AVG(EXTRACT(EPOCH FROM ("processedAt" - "createdAt")))::float AS avg
        FROM "ClosetItem"
        WHERE "imageStatus" = 'READY' AND "source" = 'UPLOAD'
          AND "processedAt" >= now() - interval '24 hours'`,
      this.prisma.$queryRaw<{ day: Date; count: bigint }[]>`
        SELECT date_trunc('day', "createdAt")::date AS day, COUNT(*) AS count
        FROM "ClosetItem" WHERE "isDeleted" = false AND "createdAt" >= ${since}
        GROUP BY 1 ORDER BY 1`,
      this.prisma.$queryRaw<{ day: Date; count: bigint }[]>`
        SELECT first_at::date AS day, COUNT(*) AS count FROM (
          SELECT "userId", MIN("createdAt") AS first_at FROM "ClosetItem" GROUP BY "userId"
        ) t WHERE first_at >= ${since} GROUP BY 1 ORDER BY 1`,
      this.prisma.$queryRaw<{ color: string; count: bigint }[]>`
        SELECT c AS color, COUNT(*) AS count
        FROM "ClosetItem", unnest("colors") AS c
        WHERE "isDeleted" = false GROUP BY c ORDER BY count DESC LIMIT 12`,
      this.prisma.$queryRaw<{ brand: string; count: bigint }[]>`
        SELECT lower(trim("brand")) AS brand, COUNT(*) AS count
        FROM "ClosetItem" WHERE "isDeleted" = false AND "brand" IS NOT NULL AND trim("brand") <> ''
        GROUP BY 1 ORDER BY count DESC LIMIT 10`,
      this.prisma.$queryRaw<{ bucket: string; users: bigint }[]>`
        SELECT CASE WHEN n <= 5 THEN '1-5' WHEN n <= 20 THEN '6-20'
                    WHEN n <= 50 THEN '21-50' ELSE '50+' END AS bucket,
               COUNT(*) AS users
        FROM (SELECT "userId", COUNT(*) AS n FROM "ClosetItem"
              WHERE "isDeleted" = false GROUP BY "userId") t
        GROUP BY 1`,
      this.prisma.user.groupBy({
        by: ['signupSource'],
        where: { isDeleted: false },
        _count: { _all: true },
      }),
      this.prisma.$queryRaw<{ day: Date; source: string | null; count: bigint }[]>`
        SELECT date_trunc('day', "createdAt")::date AS day, "signupSource" AS source, COUNT(*) AS count
        FROM "User" WHERE "isDeleted" = false AND "createdAt" >= ${since}
        GROUP BY 1, 2 ORDER BY 1`,
      this.prisma.$queryRaw<
        { id: string; mobile: string; name: string | null; lastName: string | null; items: bigint }[]
      >`
        SELECT u.id, u.mobile, u.name, u."lastName", COUNT(*) AS items
        FROM "ClosetItem" c JOIN "User" u ON u.id = c."userId"
        WHERE c."isDeleted" = false
        GROUP BY u.id ORDER BY items DESC LIMIT 5`,
    ]);

    const statusMap = Object.fromEntries(byStatus.map((s) => [s.imageStatus, s._count._all]));
    const bucketOrder = ['1-5', '6-20', '21-50', '50+'];

    return {
      rangeDays: days,
      kpis: {
        totalUsers,
        usersWithCloset,
        adoptionRate: totalUsers ? usersWithCloset / totalUsers : 0,
        totalItems,
        avgItemsPerUser: usersWithCloset ? totalItems / usersWithCloset : 0,
        itemsInRange,
        newClosetUsersInRange: num(newClosetUsersInRange[0]?.n),
        outfits,
        calendarEntries,
        wornEntries,
        aiTaggedRate: totalItems ? aiTagged / totalItems : 0,
      },
      queue: {
        pending: statusMap.PENDING ?? 0,
        processing: statusMap.PROCESSING ?? 0,
        ready: statusMap.READY ?? 0,
        failed: statusMap.FAILED ?? 0,
        avgProcessingSeconds24h: avgProc[0]?.avg ?? null,
      },
      bySource: bySource.map((s) => ({ source: s.source, count: s._count._all })),
      byCategory: byCategory.map((c) => ({ category: c.category, count: c._count._all })),
      itemsDaily: daily.map((d) => ({ day: d.day.toISOString().slice(0, 10), count: num(d.count) })),
      newClosetUsersDaily: dailyClosetUsers.map((d) => ({
        day: d.day.toISOString().slice(0, 10),
        count: num(d.count),
      })),
      topColors: colors.map((c) => ({ color: c.color, count: num(c.count) })),
      topBrands: brands.map((b) => ({ brand: b.brand, count: num(b.count) })),
      itemsPerUserDistribution: bucketOrder.map((b) => ({
        bucket: b,
        users: num(distribution.find((d) => d.bucket === b)?.users),
      })),
      signupsBySource: signups.map((s) => ({
        source: s.signupSource ?? 'UNKNOWN',
        count: s._count._all,
      })),
      signupsDaily: signupsDaily.map((s) => ({
        day: s.day.toISOString().slice(0, 10),
        source: s.source ?? 'UNKNOWN',
        count: num(s.count),
      })),
      topUsers: topUsers.map((u) => ({
        id: u.id,
        mobile: u.mobile,
        name: [u.name, u.lastName].filter(Boolean).join(' ') || null,
        items: num(u.items),
      })),
    };
  }

  async listItems(q: AdminClosetItemsQueryDto) {
    const page = q.page ?? 1;
    const limit = Math.min(q.limit ?? 24, 100);
    const where: Prisma.ClosetItemWhereInput = {
      isDeleted: false,
      ...(q.userId && { userId: q.userId }),
      ...(q.status && { imageStatus: q.status }),
      ...(q.category && { category: q.category }),
      ...(q.search?.trim() && {
        OR: [
          { name: { contains: q.search.trim(), mode: 'insensitive' } },
          { brand: { contains: q.search.trim(), mode: 'insensitive' } },
          { user: { mobile: { contains: q.search.trim() } } },
        ],
      }),
    };
    const [total, rows] = await this.prisma.$transaction([
      this.prisma.closetItem.count({ where }),
      this.prisma.closetItem.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
        include: { user: { select: { id: true, mobile: true, name: true, lastName: true } } },
      }),
    ]);
    return {
      data: rows.map((r) => ({
        ...this.items.toView(r),
        imageError: r.imageError,
        imageAttempts: r.imageAttempts,
        aiTagged: r.aiTagged,
        // مسیر عکس اصلی برای ادمین لازم است (مثلاً بررسی علت شکست)؛ فقط staff اجازهٔ دیدنش را دارد
        originalImageUrl: r.originalImageUrl,
        user: r.user,
      })),
      meta: { total, page, limit, lastPage: Math.max(1, Math.ceil(total / limit)) },
    };
  }

  async listUsers(q: AdminClosetUsersQueryDto) {
    const page = q.page ?? 1;
    const limit = Math.min(q.limit ?? 20, 100);
    const search = q.search?.trim() ? `%${q.search.trim()}%` : null;

    const rows = await this.prisma.$queryRaw<
      {
        id: string;
        mobile: string;
        name: string | null;
        lastName: string | null;
        signupSource: string | null;
        items: bigint;
        failed: bigint;
        outfits: bigint;
        lastAt: Date;
        total: bigint;
      }[]
    >`
      SELECT u.id, u.mobile, u.name, u."lastName", u."signupSource",
             COUNT(c.id) AS items,
             COUNT(c.id) FILTER (WHERE c."imageStatus" = 'FAILED') AS failed,
             (SELECT COUNT(*) FROM "ClosetOutfit" o WHERE o."userId" = u.id AND o."isDeleted" = false) AS outfits,
             MAX(c."createdAt") AS "lastAt",
             COUNT(*) OVER () AS total
      FROM "User" u JOIN "ClosetItem" c ON c."userId" = u.id AND c."isDeleted" = false
      WHERE (${search}::text IS NULL OR u.mobile LIKE ${search} OR u.name ILIKE ${search} OR u."lastName" ILIKE ${search})
      GROUP BY u.id
      ORDER BY items DESC, "lastAt" DESC
      LIMIT ${limit}::int OFFSET ${(page - 1) * limit}::int`;

    const total = num(rows[0]?.total);
    return {
      data: rows.map((r) => ({
        id: r.id,
        mobile: r.mobile,
        name: [r.name, r.lastName].filter(Boolean).join(' ') || null,
        signupSource: r.signupSource,
        items: num(r.items),
        failed: num(r.failed),
        outfits: num(r.outfits),
        lastAt: r.lastAt,
      })),
      meta: { total, page, limit, lastPage: Math.max(1, Math.ceil(total / limit)) },
    };
  }

  async reprocess(id: string) {
    const item = await this.prisma.closetItem.findFirst({ where: { id, isDeleted: false } });
    if (!item) throw new NotFoundException('لباس پیدا نشد');
    return this.items.requeue(id);
  }

  async reprocessFailed() {
    const res = await this.prisma.closetItem.updateMany({
      where: { isDeleted: false, imageStatus: 'FAILED', source: 'UPLOAD', originalImageUrl: { not: null } },
      data: { imageStatus: 'PENDING', imageAttempts: 0, imageError: null, processingStartedAt: null },
    });
    return { requeued: res.count };
  }

  /** مدیریت محتوا: حذف لباس نامناسب (عکس‌ها هم پاک می‌شوند). */
  async removeItem(id: string) {
    const item = await this.prisma.closetItem.findFirst({ where: { id, isDeleted: false } });
    if (!item) throw new NotFoundException('لباس پیدا نشد');
    await this.prisma.$transaction([
      this.prisma.closetOutfitItem.deleteMany({ where: { itemId: id } }),
      this.prisma.closetItem.update({
        where: { id },
        data: {
          isDeleted: true,
          deletedAt: new Date(),
          originalImageUrl: null,
          imageUrl: null,
          thumbUrl: null,
        },
      }),
    ]);
    if (item.source === 'UPLOAD') {
      await Promise.all(
        [item.originalImageUrl, item.imageUrl, item.thumbUrl]
          .filter((u): u is string => !!u)
          .map((u) => this.minio.deleteFile(u)),
      );
    }
    return { success: true };
  }

  getSettings() {
    return this.settings.get();
  }

  updateSettings(dto: UpdateClosetSettingsDto) {
    return this.settings.update(dto);
  }
}
