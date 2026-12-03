import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ClosetCategory, ClosetItem, ClosetSeason, Prisma } from '@prisma/client';
import { PrismaService } from '../shared/prisma/prisma.service';
import { MinioService } from '../shared/minio/minio.service';
import { ClosetImageService, InvalidImageError } from './closet-image.service';
import { ClosetImageProcessor } from './closet-image.processor';
import { ClosetSettingsService } from './closet-settings.service';
import {
  CreateClosetItemDto,
  ClosetItemQueryDto,
  UpdateClosetItemDto,
} from './dtos/item.dto';
import { CLOSET_FOLDER_ORIGINALS } from './closet.constants';

const ALLOWED_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const MAX_PAGE_SIZE = 60;

export type ClosetItemView = ReturnType<ClosetItemsService['toView']>;

/** نقشهٔ کلمات کلیدی دستهٔ محصول دیواین → دستهٔ کمد (best-effort؛ ناموفق = بدون دسته). */
const CATEGORY_KEYWORDS: [RegExp, ClosetCategory][] = [
  [/گوشواره|گردنبند|دستبند|انگشتر|زیورآلات|جواهر|آویز/, 'JEWELRY'],
  [/مانتو/, 'MANTO'],
  [/شال|روسری|اسکارف/, 'SCARF'],
  [/کیف/, 'BAG'],
  [/کفش|کتونی|صندل|بوت/, 'SHOES'],
  [/شلوار|دامن/, 'BOTTOM'],
  [/پیراهن|سارافون|لباس مجلسی|ماکسی/, 'DRESS'],
  [/کت|پالتو|ژاکت|بارانی|کاپشن/, 'OUTERWEAR'],
  [/بلوز|شومیز|تونیک|تیشرت|تی‌شرت|هودی|سویشرت/, 'TOP'],
  [/اکسسوری|کمربند|عینک|کلاه/, 'ACCESSORY'],
];

function guessCategory(title: string): ClosetCategory | null {
  for (const [re, cat] of CATEGORY_KEYWORDS) if (re.test(title)) return cat;
  return null;
}

interface ItemFieldsData {
  name?: string | null;
  category?: ClosetCategory;
  colors?: string[];
  seasons?: ClosetSeason[];
  occasions?: string[];
  brand?: string | null;
  size?: string | null;
  purchasePrice?: number;
  purchasedAt?: Date;
  notes?: string | null;
  isFavorite?: boolean;
}

@Injectable()
export class ClosetItemsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly minio: MinioService,
    private readonly images: ClosetImageService,
    private readonly processor: ClosetImageProcessor,
    private readonly settings: ClosetSettingsService,
  ) {}

  /** خروجی عمومی API؛ مسیر عکس اصلی (خصوصی) عمداً در پاسخ نیست. */
  toView(item: ClosetItem) {
    const price = item.purchasePrice;
    return {
      id: item.id,
      name: item.name,
      category: item.category,
      colors: item.colors,
      seasons: item.seasons,
      occasions: item.occasions,
      brand: item.brand,
      size: item.size,
      purchasePrice: price,
      purchasedAt: item.purchasedAt,
      notes: item.notes,
      source: item.source,
      productId: item.productId,
      imageUrl: item.imageUrl,
      thumbUrl: item.thumbUrl,
      imageStatus: item.imageStatus,
      isFavorite: item.isFavorite,
      wearCount: item.wearCount,
      lastWornAt: item.lastWornAt,
      costPerWear: price && item.wearCount > 0 ? Math.round(price / item.wearCount) : null,
      createdAt: item.createdAt,
    };
  }

  private async assertEnabled() {
    const s = await this.settings.get();
    if (!s.enabled) {
      throw new ForbiddenException('کمد دیجیتال موقتاً در دسترس نیست');
    }
    return s;
  }

  private async assertUnderLimit(userId: string, adding: number, max: number) {
    const count = await this.prisma.closetItem.count({
      where: { userId, isDeleted: false },
    });
    if (count + adding > max) {
      throw new BadRequestException(
        `حداکثر ${max} لباس می‌تونی توی کمدت داشته باشی`,
      );
    }
  }

  async create(
    userId: string,
    file: Express.Multer.File | undefined,
    dto: CreateClosetItemDto,
  ) {
    const settings = await this.assertEnabled();
    if (!file) throw new BadRequestException('عکس لباس الزامی است');
    if (!ALLOWED_MIMES.has(file.mimetype)) {
      throw new BadRequestException('فقط عکس JPG، PNG یا WebP پذیرفته می‌شود');
    }
    await this.assertUnderLimit(userId, 1, settings.maxItemsPerUser);

    let original: Buffer;
    try {
      original = await this.images.normalizeOriginal(file.buffer);
    } catch (err) {
      if (err instanceof InvalidImageError) {
        throw new BadRequestException('عکس نامعتبر یا خیلی کوچک است');
      }
      throw err;
    }

    const originalImageUrl = await this.minio.uploadBuffer(
      original,
      'image/webp',
      CLOSET_FOLDER_ORIGINALS,
      '.webp',
    );

    const item = await this.prisma.closetItem.create({
      data: {
        userId,
        originalImageUrl,
        ...this.fieldsToData(dto),
      },
    });
    this.processor.kick();
    return this.toView(item);
  }

  /** '' یعنی «پاک کن»؛ undefined یعنی «دست نزن». */
  private fieldsToData(dto: Partial<UpdateClosetItemDto>): ItemFieldsData {
    const str = (v: string | undefined) =>
      v === undefined ? undefined : v.trim() === '' ? null : v.trim();
    return {
      name: str(dto.name),
      category: dto.category,
      colors: dto.colors,
      seasons: dto.seasons,
      occasions: dto.occasions?.map((o) => o.trim()).filter(Boolean),
      brand: str(dto.brand),
      size: str(dto.size),
      purchasePrice: dto.purchasePrice,
      purchasedAt: dto.purchasedAt ? new Date(dto.purchasedAt) : undefined,
      notes: str(dto.notes),
      isFavorite: dto.isFavorite,
    };
  }

  async list(userId: string, q: ClosetItemQueryDto) {
    const page = q.page ?? 1;
    const limit = Math.min(q.limit ?? 30, MAX_PAGE_SIZE);

    const where: Prisma.ClosetItemWhereInput = {
      userId,
      isDeleted: false,
      ...(q.category && { category: q.category }),
      ...(q.color && { colors: { has: q.color } }),
      ...(q.season && { seasons: { has: q.season } }),
      ...(q.favorite && { isFavorite: true }),
      ...(q.unworn && { wearCount: 0 }),
      ...(q.status && { imageStatus: q.status }),
      ...(q.search?.trim() && {
        OR: [
          { name: { contains: q.search.trim(), mode: 'insensitive' } },
          { brand: { contains: q.search.trim(), mode: 'insensitive' } },
        ],
      }),
    };

    const orderBy: Prisma.ClosetItemOrderByWithRelationInput[] = (() => {
      switch (q.sort) {
        case 'oldest':
          return [{ createdAt: 'asc' }];
        case 'mostWorn':
          return [{ wearCount: 'desc' }, { createdAt: 'desc' }];
        case 'leastWorn':
          return [{ wearCount: 'asc' }, { createdAt: 'desc' }];
        case 'priceHigh':
          return [{ purchasePrice: { sort: 'desc', nulls: 'last' } }, { createdAt: 'desc' }];
        default:
          return [{ createdAt: 'desc' }];
      }
    })();

    const [total, rows] = await this.prisma.$transaction([
      this.prisma.closetItem.count({ where }),
      this.prisma.closetItem.findMany({
        where,
        orderBy,
        skip: (page - 1) * limit,
        take: limit,
      }),
    ]);

    return {
      data: rows.map((r) => this.toView(r)),
      meta: { total, page, limit, lastPage: Math.max(1, Math.ceil(total / limit)) },
    };
  }

  async getOwned(userId: string, id: string): Promise<ClosetItem> {
    const item = await this.prisma.closetItem.findFirst({
      where: { id, userId, isDeleted: false },
    });
    if (!item) throw new NotFoundException('لباس پیدا نشد');
    return item;
  }

  async get(userId: string, id: string) {
    return this.toView(await this.getOwned(userId, id));
  }

  async update(userId: string, id: string, dto: UpdateClosetItemDto) {
    await this.getOwned(userId, id);
    const updated = await this.prisma.closetItem.update({
      where: { id },
      data: this.fieldsToData(dto),
    });
    return this.toView(updated);
  }

  async remove(userId: string, id: string) {
    const item = await this.getOwned(userId, id);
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
    // حریم خصوصی: بعد از حذف، فایل‌ها هم پاک می‌شوند (سفارشی‌های دیواین فایل مشترک محصول‌اند و پاک نمی‌شوند)
    if (item.source === 'UPLOAD') {
      await Promise.all(
        [item.originalImageUrl, item.imageUrl, item.thumbUrl]
          .filter((u): u is string => !!u)
          .map((u) => this.minio.deleteFile(u)),
      );
    }
    return { success: true };
  }

  /** کاربر می‌تواند فقط آیتم‌های ناموفق را دوباره به صف بدهد. */
  async reprocess(userId: string, id: string) {
    const item = await this.getOwned(userId, id);
    if (item.source !== 'UPLOAD' || !item.originalImageUrl) {
      throw new BadRequestException('این لباس نیاز به پردازش مجدد ندارد');
    }
    if (item.imageStatus !== 'FAILED') {
      throw new BadRequestException('فقط عکس‌های ناموفق دوباره پردازش می‌شوند');
    }
    return this.requeue(id);
  }

  async requeue(id: string) {
    const updated = await this.prisma.closetItem.update({
      where: { id },
      data: {
        imageStatus: 'PENDING',
        imageAttempts: 0,
        imageError: null,
        processingStartedAt: null,
      },
    });
    this.processor.kick();
    return this.toView(updated);
  }

  // ---------------------------------------------------------------------
  // ورود لباس‌های خریداری‌شده از دیواین
  // ---------------------------------------------------------------------

  /** آیتم‌های سفارش‌های پرداخت‌شدهٔ کاربر که هنوز وارد کمد نشده‌اند. */
  async importableFromOrders(userId: string) {
    const [orderItems, imported] = await Promise.all([
      this.prisma.orderItem.findMany({
        where: {
          isDeleted: false,
          order: {
            userId,
            isDeleted: false,
            paymentStatus: 'PAID',
            orderStatus: { not: 'CANCELED' },
          },
        },
        include: {
          order: { select: { paidAt: true, createdAt: true } },
          product: { select: { id: true, title: true, images: true } },
        },
        orderBy: { createdAt: 'desc' },
        take: 200,
      }),
      this.prisma.closetItem.findMany({
        where: { userId, isDeleted: false, source: 'DIVINE_ORDER' },
        select: { orderItemId: true, productId: true },
      }),
    ]);

    const importedOrderItems = new Set(imported.map((i) => i.orderItemId));
    const importedProducts = new Set(imported.map((i) => i.productId));
    const seenProducts = new Set<string>();

    return orderItems
      .filter((oi) => {
        if (importedOrderItems.has(oi.id) || importedProducts.has(oi.productId)) return false;
        // یک محصول در چند سفارش/سایز فقط یک بار پیشنهاد می‌شود
        if (seenProducts.has(oi.productId)) return false;
        seenProducts.add(oi.productId);
        return true;
      })
      .map((oi) => ({
        orderItemId: oi.id,
        productId: oi.productId,
        title: oi.product.title,
        image: oi.product.images[0] ?? null,
        purchasedAt: oi.order.paidAt ?? oi.order.createdAt,
        unitPrice: Number(oi.unitDiscountPrice ?? oi.unitPrice),
      }));
  }

  async importFromOrders(userId: string, orderItemIds: string[]) {
    const settings = await this.assertEnabled();
    const unique = [...new Set(orderItemIds)];

    const orderItems = await this.prisma.orderItem.findMany({
      where: {
        id: { in: unique },
        isDeleted: false,
        order: { userId, isDeleted: false, paymentStatus: 'PAID' },
      },
      include: {
        order: { select: { paidAt: true, createdAt: true } },
        product: { select: { id: true, title: true, images: true } },
      },
    });
    if (orderItems.length === 0) {
      throw new NotFoundException('آیتمی برای افزودن پیدا نشد');
    }
    await this.assertUnderLimit(userId, orderItems.length, settings.maxItemsPerUser);

    const existing = await this.prisma.closetItem.findMany({
      where: { userId, isDeleted: false, productId: { in: orderItems.map((o) => o.productId) } },
      select: { productId: true },
    });
    const have = new Set(existing.map((e) => e.productId));
    const toCreate = orderItems.filter((o) => !have.has(o.productId));
    if (toCreate.length === 0) {
      throw new ConflictException('این لباس‌ها قبلاً به کمدت اضافه شدن');
    }

    const created = await this.prisma.$transaction(
      toCreate.map((oi) => {
        const image = oi.product.images[0] ?? null;
        return this.prisma.closetItem.create({
          data: {
            userId,
            source: 'DIVINE_ORDER',
            productId: oi.productId,
            orderItemId: oi.id,
            name: oi.product.title,
            brand: 'Divine Style',
            category: guessCategory(oi.product.title),
            purchasePrice: Math.round(Number(oi.unitDiscountPrice ?? oi.unitPrice)),
            purchasedAt: oi.order.paidAt ?? oi.order.createdAt,
            // عکس محصول دیواین از قبل استودیویی است؛ نیازی به صف پردازش نیست
            imageUrl: image,
            thumbUrl: image,
            imageStatus: 'READY',
            processedAt: new Date(),
          },
        });
      }),
    );
    return { data: created.map((c) => this.toView(c)) };
  }
}
