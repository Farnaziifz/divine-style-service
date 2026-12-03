import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Interval } from '@nestjs/schedule';
import { PrismaService } from '../shared/prisma/prisma.service';
import { MinioService } from '../shared/minio/minio.service';
import { ClosetImageService } from './closet-image.service';
import { ClosetAiTaggingService } from './closet-ai-tagging.service';
import { ClosetSettingsService } from './closet-settings.service';
import { CLOSET_FOLDER_ITEMS, CLOSET_FOLDER_THUMBS } from './closet.constants';

const MAX_ATTEMPTS = 3;
const STUCK_AFTER_MINUTES = 5;

/**
 * صف پردازش عکس‌ها روی خود Postgres (بدون Redis): `FOR UPDATE SKIP LOCKED` باعث می‌شود
 * چند instance بک‌اند هم‌زمان کار کنند بدون اینکه یک آیتم دو بار برداشته شود.
 * rembg CPU-سنگین است، پس هم‌زمانی هر instance کم و قابل تنظیم است (CLOSET_IMAGE_CONCURRENCY).
 */
@Injectable()
export class ClosetImageProcessor {
  private readonly logger = new Logger(ClosetImageProcessor.name);
  private running = 0;
  private claiming = false;
  private readonly concurrency: number;

  constructor(
    private readonly prisma: PrismaService,
    private readonly minio: MinioService,
    private readonly images: ClosetImageService,
    private readonly tagging: ClosetAiTaggingService,
    private readonly settings: ClosetSettingsService,
    config: ConfigService,
  ) {
    const n = Number(config.get<string>('CLOSET_IMAGE_CONCURRENCY') ?? 2);
    this.concurrency = Number.isInteger(n) && n > 0 ? n : 2;
  }

  /** بعد از آپلود صدا زده می‌شود تا کاربر منتظر tick بعدی نماند. */
  kick() {
    void this.tick();
  }

  @Interval(3000)
  async tick() {
    if (this.claiming) return;
    const free = this.concurrency - this.running;
    if (free <= 0) return;

    this.claiming = true;
    let ids: string[] = [];
    try {
      ids = await this.claim(free);
    } catch (err) {
      this.logger.error(`claim failed: ${(err as Error).message}`);
    } finally {
      this.claiming = false;
    }

    for (const id of ids) {
      this.running++;
      void this.process(id)
        .catch((err) =>
          this.logger.error(`process ${id} crashed: ${(err as Error).message}`),
        )
        .finally(() => {
          this.running--;
        });
    }
  }

  private async claim(limit: number): Promise<string[]> {
    // backoff: تلاش n‌ام حداقل n×۲۰ ثانیه بعد از قبلی؛ PROCESSING گیرکرده (crash) هم دوباره برداشته می‌شود
    const rows = await this.prisma.$queryRaw<{ id: string }[]>`
      UPDATE "ClosetItem" SET
        "imageStatus" = 'PROCESSING',
        "processingStartedAt" = now(),
        "imageAttempts" = "imageAttempts" + 1
      WHERE id IN (
        SELECT id FROM "ClosetItem"
        WHERE "isDeleted" = false
          AND "originalImageUrl" IS NOT NULL
          AND (
            ("imageStatus" = 'PENDING' AND (
              "processingStartedAt" IS NULL
              OR "processingStartedAt" < now() - ("imageAttempts" * interval '20 seconds')
            ))
            OR ("imageStatus" = 'PROCESSING'
              AND "processingStartedAt" < now() - make_interval(mins => ${STUCK_AFTER_MINUTES}::int))
          )
        ORDER BY "createdAt"
        LIMIT ${limit}::int
        FOR UPDATE SKIP LOCKED
      )
      RETURNING id`;
    return rows.map((r) => r.id);
  }

  private async process(id: string) {
    const item = await this.prisma.closetItem.findUnique({ where: { id } });
    if (!item || item.isDeleted || !item.originalImageUrl) return;

    try {
      const original = await this.minio.getFileBuffer(item.originalImageUrl);
      const bgOff = this.images.isBackgroundRemovalDisabled();
      const source = bgOff ? original : await this.images.removeBackground(original);
      const { full, thumb } = await this.images.render(source, !bgOff);

      const [imageUrl, thumbUrl] = await Promise.all([
        this.minio.uploadBuffer(full, 'image/webp', CLOSET_FOLDER_ITEMS, '.webp'),
        this.minio.uploadBuffer(thumb, 'image/webp', CLOSET_FOLDER_THUMBS, '.webp'),
      ]);

      await this.prisma.closetItem.update({
        where: { id },
        data: {
          imageUrl,
          thumbUrl,
          imageStatus: 'READY',
          imageError: null,
          processedAt: new Date(),
        },
      });

      await this.autoTag(id, thumb);
    } catch (err) {
      await this.handleFailure(id, item.imageAttempts, err as Error);
    }
  }

  private async handleFailure(id: string, attempts: number, err: Error) {
    this.logger.warn(`item ${id} attempt ${attempts} failed: ${err.message}`);
    const message = err.message.slice(0, 300);

    if (attempts < MAX_ATTEMPTS) {
      await this.prisma.closetItem.update({
        where: { id },
        data: { imageStatus: 'PENDING', imageError: message },
      });
      return;
    }

    // نتیجهٔ نهایی ناموفق: آیتم قابل استفاده بماند → عکس اصلی (بدون حذف پس‌زمینه) منتشر می‌شود
    try {
      const item = await this.prisma.closetItem.findUnique({ where: { id } });
      if (!item?.originalImageUrl) throw new Error('no original');
      const original = await this.minio.getFileBuffer(item.originalImageUrl);
      const { full, thumb } = await this.images.render(original, false);
      const [imageUrl, thumbUrl] = await Promise.all([
        this.minio.uploadBuffer(full, 'image/webp', CLOSET_FOLDER_ITEMS, '.webp'),
        this.minio.uploadBuffer(thumb, 'image/webp', CLOSET_FOLDER_THUMBS, '.webp'),
      ]);
      await this.prisma.closetItem.update({
        where: { id },
        data: { imageUrl, thumbUrl, imageStatus: 'FAILED', imageError: message },
      });
    } catch (fallbackErr) {
      this.logger.error(`fallback for ${id} failed: ${(fallbackErr as Error).message}`);
      await this.prisma.closetItem.update({
        where: { id },
        data: { imageStatus: 'FAILED', imageError: message },
      });
    }
  }

  private async autoTag(id: string, thumb: Buffer) {
    const settings = await this.settings.get();
    if (!settings.aiTagging || !this.tagging.isConfigured()) return;

    const tags = await this.tagging.tag(await this.images.forVision(thumb));
    if (!tags) return;

    // فقط فیلدهای هنوز خالی را پر می‌کنیم؛ انتخاب کاربر هرگز overwrite نمی‌شود
    const fresh = await this.prisma.closetItem.findUnique({ where: { id } });
    if (!fresh || fresh.isDeleted) return;
    await this.prisma.closetItem.update({
      where: { id },
      data: {
        category: fresh.category ?? tags.category,
        colors: fresh.colors.length ? undefined : tags.colors,
        seasons: fresh.seasons.length ? undefined : tags.seasons,
        name: fresh.name ?? tags.name,
        aiTagged: true,
      },
    });
  }
}
