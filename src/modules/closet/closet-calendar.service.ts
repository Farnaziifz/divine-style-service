import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { ClosetEntryStatus, Prisma } from '@prisma/client';
import { PrismaService } from '../shared/prisma/prisma.service';
import { ClosetOutfitsService } from './closet-outfits.service';
import {
  CalendarQueryDto,
  CreateCalendarEntryDto,
  UpdateCalendarEntryDto,
} from './dtos/outfit.dto';
import { MAX_CALENDAR_RANGE_DAYS, MAX_ENTRIES_PER_DAY } from './closet.constants';

const DAY_MS = 86_400_000;

const entryInclude = {
  outfit: { include: ClosetOutfitsService.include },
} satisfies Prisma.ClosetCalendarEntryInclude;

type EntryWithOutfit = Prisma.ClosetCalendarEntryGetPayload<{
  include: typeof entryInclude;
}>;

/** «امروز» به وقت تهران، YYYY-MM-DD (سرور UTC است و بعد از ۲۰:۳۰ UTC روز ایران عوض شده). */
function todayInTehran(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Tehran' }).format(new Date());
}

function toDbDate(isoDate: string): Date {
  return new Date(`${isoDate.slice(0, 10)}T00:00:00.000Z`);
}

function fromDbDate(d: Date): string {
  return d.toISOString().slice(0, 10);
}

@Injectable()
export class ClosetCalendarService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly outfits: ClosetOutfitsService,
  ) {}

  private toView(e: EntryWithOutfit) {
    return {
      id: e.id,
      date: fromDbDate(e.date),
      status: e.status,
      note: e.note,
      outfit: this.outfits.toView(e.outfit),
    };
  }

  async list(userId: string, q: CalendarQueryDto) {
    const from = toDbDate(q.from);
    const to = toDbDate(q.to);
    const days = (to.getTime() - from.getTime()) / DAY_MS;
    if (days < 0) throw new BadRequestException('بازهٔ تاریخ نامعتبر است');
    if (days > MAX_CALENDAR_RANGE_DAYS) {
      throw new BadRequestException(`حداکثر بازهٔ ${MAX_CALENDAR_RANGE_DAYS} روز مجاز است`);
    }
    const rows = await this.prisma.closetCalendarEntry.findMany({
      where: { userId, date: { gte: from, lte: to } },
      orderBy: [{ date: 'asc' }, { createdAt: 'asc' }],
      include: entryInclude,
    });
    return { data: rows.map((r) => this.toView(r)) };
  }

  async create(userId: string, dto: CreateCalendarEntryDto) {
    const date = toDbDate(dto.date);
    const status = dto.status ?? 'PLANNED';
    this.assertStatusAllowedForDate(status, dto.date);

    const outfit = await this.prisma.closetOutfit.findFirst({
      where: { id: dto.outfitId, userId, isDeleted: false },
      select: { id: true },
    });
    if (!outfit) throw new NotFoundException('ست پیدا نشد');

    const sameDay = await this.prisma.closetCalendarEntry.findMany({
      where: { userId, date },
      select: { outfitId: true },
    });
    if (sameDay.some((e) => e.outfitId === dto.outfitId)) {
      throw new BadRequestException('این ست قبلاً برای همین روز ثبت شده');
    }
    if (sameDay.length >= MAX_ENTRIES_PER_DAY) {
      throw new BadRequestException(`برای هر روز حداکثر ${MAX_ENTRIES_PER_DAY} ست می‌شه ثبت کرد`);
    }

    const created = await this.prisma.$transaction(async (tx) => {
      const entry = await tx.closetCalendarEntry.create({
        data: { userId, date, outfitId: dto.outfitId, note: dto.note?.trim() || null },
      });
      if (status === 'WORN') await this.applyWorn(tx, entry.id, date);
      return tx.closetCalendarEntry.findUniqueOrThrow({
        where: { id: entry.id },
        include: entryInclude,
      });
    });
    return this.toView(created);
  }

  async update(userId: string, id: string, dto: UpdateCalendarEntryDto) {
    const entry = await this.getOwned(userId, id);
    if (dto.status) this.assertStatusAllowedForDate(dto.status, fromDbDate(entry.date));

    const updated = await this.prisma.$transaction(async (tx) => {
      if (dto.status === 'WORN' && entry.status !== 'WORN') {
        await this.applyWorn(tx, id, entry.date);
      } else if (dto.status === 'PLANNED' && entry.status === 'WORN') {
        await this.revertWorn(tx, id);
      }
      return tx.closetCalendarEntry.update({
        where: { id },
        data: { note: dto.note === undefined ? undefined : dto.note.trim() || null },
        include: entryInclude,
      });
    });
    return this.toView(updated);
  }

  async remove(userId: string, id: string) {
    const entry = await this.getOwned(userId, id);
    await this.prisma.$transaction(async (tx) => {
      if (entry.status === 'WORN') await this.revertWorn(tx, id);
      await tx.closetCalendarEntry.delete({ where: { id } });
    });
    return { success: true };
  }

  private async getOwned(userId: string, id: string) {
    const entry = await this.prisma.closetCalendarEntry.findFirst({
      where: { id, userId },
    });
    if (!entry) throw new NotFoundException('برنامه پیدا نشد');
    return entry;
  }

  private assertStatusAllowedForDate(status: ClosetEntryStatus, isoDate: string) {
    if (status === 'WORN' && isoDate.slice(0, 10) > todayInTehran()) {
      throw new BadRequestException('برای روزهای آینده نمی‌شه «پوشیدم» ثبت کرد');
    }
  }

  /** شمارندهٔ استفاده را یک‌بار اعمال می‌کند و لباس‌های ست را snapshot می‌گیرد. */
  private async applyWorn(tx: Prisma.TransactionClient, entryId: string, date: Date) {
    const entry = await tx.closetCalendarEntry.findUniqueOrThrow({
      where: { id: entryId },
      include: {
        outfit: {
          select: {
            items: { where: { item: { isDeleted: false } }, select: { itemId: true } },
          },
        },
      },
    });
    if (entry.wornAppliedAt) return;
    const itemIds = entry.outfit.items.map((i) => i.itemId);

    if (itemIds.length) {
      await tx.$executeRaw`
        UPDATE "ClosetItem" SET
          "wearCount" = "wearCount" + 1,
          "lastWornAt" = GREATEST(COALESCE("lastWornAt", ${date}::date), ${date}::date)
        WHERE id = ANY(${itemIds}::uuid[])`;
    }
    await tx.closetCalendarEntry.update({
      where: { id: entryId },
      data: { status: 'WORN', wornAppliedAt: new Date(), itemIds },
    });
  }

  private async revertWorn(tx: Prisma.TransactionClient, entryId: string) {
    const entry = await tx.closetCalendarEntry.findUniqueOrThrow({ where: { id: entryId } });
    if (!entry.wornAppliedAt) {
      await tx.closetCalendarEntry.update({ where: { id: entryId }, data: { status: 'PLANNED' } });
      return;
    }
    if (entry.itemIds.length) {
      await tx.$executeRaw`
        UPDATE "ClosetItem" i SET
          "wearCount" = GREATEST(i."wearCount" - 1, 0),
          "lastWornAt" = (
            SELECT MAX(e."date") FROM "ClosetCalendarEntry" e
            WHERE e.status = 'WORN' AND e.id <> ${entryId}::uuid
              AND i.id::text = ANY(e."itemIds")
          )
        WHERE i.id = ANY(${entry.itemIds}::uuid[])`;
    }
    await tx.closetCalendarEntry.update({
      where: { id: entryId },
      data: { status: 'PLANNED', wornAppliedAt: null, itemIds: [] },
    });
  }
}
