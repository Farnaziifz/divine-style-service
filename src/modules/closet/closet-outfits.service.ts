import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../shared/prisma/prisma.service';
import { ClosetItemsService } from './closet-items.service';
import { CreateOutfitDto, OutfitQueryDto, UpdateOutfitDto } from './dtos/outfit.dto';
import { MAX_OUTFITS_PER_USER } from './closet.constants';

const outfitInclude = {
  items: {
    orderBy: { position: 'asc' },
    where: { item: { isDeleted: false } },
    include: { item: true },
  },
} satisfies Prisma.ClosetOutfitInclude;

export type OutfitWithItems = Prisma.ClosetOutfitGetPayload<{
  include: typeof outfitInclude;
}>;

@Injectable()
export class ClosetOutfitsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly items: ClosetItemsService,
  ) {}

  static include = outfitInclude;

  toView(outfit: OutfitWithItems) {
    return {
      id: outfit.id,
      name: outfit.name,
      occasion: outfit.occasion,
      seasons: outfit.seasons,
      notes: outfit.notes,
      isFavorite: outfit.isFavorite,
      items: outfit.items.map((oi) => this.items.toView(oi.item)),
      createdAt: outfit.createdAt,
    };
  }

  /** همهٔ itemIds باید متعلق به همین کاربر و حذف‌نشده باشند. */
  private async assertItemsOwned(userId: string, itemIds: string[]) {
    const count = await this.prisma.closetItem.count({
      where: { id: { in: itemIds }, userId, isDeleted: false },
    });
    if (count !== itemIds.length) {
      throw new BadRequestException('بعضی از لباس‌های انتخاب‌شده معتبر نیستند');
    }
  }

  async create(userId: string, dto: CreateOutfitDto) {
    const total = await this.prisma.closetOutfit.count({
      where: { userId, isDeleted: false },
    });
    if (total >= MAX_OUTFITS_PER_USER) {
      throw new BadRequestException(`حداکثر ${MAX_OUTFITS_PER_USER} ست می‌تونی بسازی`);
    }
    await this.assertItemsOwned(userId, dto.itemIds);

    const outfit = await this.prisma.closetOutfit.create({
      data: {
        userId,
        name: dto.name.trim(),
        occasion: dto.occasion?.trim() || null,
        seasons: dto.seasons ?? [],
        notes: dto.notes?.trim() || null,
        items: {
          create: dto.itemIds.map((itemId, position) => ({ itemId, position })),
        },
      },
      include: outfitInclude,
    });
    return this.toView(outfit);
  }

  async list(userId: string, q: OutfitQueryDto) {
    const page = q.page ?? 1;
    const limit = Math.min(q.limit ?? 20, 50);
    const where: Prisma.ClosetOutfitWhereInput = {
      userId,
      isDeleted: false,
      ...(q.favorite && { isFavorite: true }),
      ...(q.search?.trim() && {
        name: { contains: q.search.trim(), mode: 'insensitive' },
      }),
    };
    const [total, rows] = await this.prisma.$transaction([
      this.prisma.closetOutfit.count({ where }),
      this.prisma.closetOutfit.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
        include: outfitInclude,
      }),
    ]);
    return {
      data: rows.map((r) => this.toView(r)),
      meta: { total, page, limit, lastPage: Math.max(1, Math.ceil(total / limit)) },
    };
  }

  private async getOwned(userId: string, id: string) {
    const outfit = await this.prisma.closetOutfit.findFirst({
      where: { id, userId, isDeleted: false },
      include: outfitInclude,
    });
    if (!outfit) throw new NotFoundException('ست پیدا نشد');
    return outfit;
  }

  async get(userId: string, id: string) {
    return this.toView(await this.getOwned(userId, id));
  }

  async update(userId: string, id: string, dto: UpdateOutfitDto) {
    await this.getOwned(userId, id);
    if (dto.itemIds) await this.assertItemsOwned(userId, dto.itemIds);

    const updated = await this.prisma.$transaction(async (tx) => {
      if (dto.itemIds) {
        await tx.closetOutfitItem.deleteMany({ where: { outfitId: id } });
        await tx.closetOutfitItem.createMany({
          data: dto.itemIds.map((itemId, position) => ({ outfitId: id, itemId, position })),
        });
      }
      return tx.closetOutfit.update({
        where: { id },
        data: {
          name: dto.name?.trim(),
          occasion: dto.occasion === undefined ? undefined : dto.occasion.trim() || null,
          seasons: dto.seasons,
          notes: dto.notes === undefined ? undefined : dto.notes.trim() || null,
          isFavorite: dto.isFavorite,
        },
        include: outfitInclude,
      });
    });
    return this.toView(updated);
  }

  async remove(userId: string, id: string) {
    await this.getOwned(userId, id);
    await this.prisma.$transaction([
      // برنامه‌های آینده/پوشیده‌نشده حذف می‌شوند؛ سابقهٔ «پوشیده‌شده» برای آمار باقی می‌ماند
      this.prisma.closetCalendarEntry.deleteMany({
        where: { outfitId: id, status: 'PLANNED' },
      }),
      this.prisma.closetOutfit.update({
        where: { id },
        data: { isDeleted: true, deletedAt: new Date() },
      }),
    ]);
    return { success: true };
  }
}
