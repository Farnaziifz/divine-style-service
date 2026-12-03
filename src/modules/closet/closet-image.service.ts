import { Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
// sharp 0.35 ships ESM-first typings, but the project compiles to CommonJS without esModuleInterop:
// a default import would be `undefined` at runtime, so require() it and borrow the default-export type.
// eslint-disable-next-line @typescript-eslint/no-var-requires
const sharp = require('sharp') as typeof import('sharp').default;

const FULL_SIZE = 1000;
const CANVAS_SIZE = 1100;
const THUMB_SIZE = 400;
const ORIGINAL_MAX = 1600;

export interface RenderedImages {
  full: Buffer;
  thumb: Buffer;
}

/** همهٔ کارهای تصویر کمد: نرمال‌سازی ورودی، حذف پس‌زمینه (rembg) و ساخت عکس استودیویی + thumbnail. */
@Injectable()
export class ClosetImageService {
  private readonly logger = new Logger(ClosetImageService.name);

  constructor(private readonly config: ConfigService) {}

  /** برای dev بدون rembg: فقط نرمال‌سازی/کادربندی، بدون حذف پس‌زمینه. */
  isBackgroundRemovalDisabled(): boolean {
    return (this.config.get<string>('REMBG_DISABLED') ?? 'false') === 'true';
  }

  /**
   * ورودی کاربر را اعتبارسنجی می‌کند (واقعاً decode می‌شود، نه فقط mimetype)،
   * چرخش EXIF را اعمال و به حداکثر ۱۶۰۰ پیکسل کوچک می‌کند. خروجی webp است.
   */
  async normalizeOriginal(input: Buffer): Promise<Buffer> {
    try {
      const meta = await sharp(input, { limitInputPixels: 80_000_000 }).metadata();
      if (!meta.width || !meta.height || meta.width < 100 || meta.height < 100) {
        throw new Error('too small');
      }
      return await sharp(input, { limitInputPixels: 80_000_000 })
        .rotate()
        .resize({
          width: ORIGINAL_MAX,
          height: ORIGINAL_MAX,
          fit: 'inside',
          withoutEnlargement: true,
        })
        .webp({ quality: 85 })
        .toBuffer();
    } catch {
      return Promise.reject(new InvalidImageError());
    }
  }

  async removeBackground(original: Buffer): Promise<Buffer> {
    const baseUrl = (this.config.get<string>('REMBG_URL') ?? '').replace(/\/+$/, '');
    if (!baseUrl) {
      throw new ServiceUnavailableException('REMBG_URL تنظیم نشده است');
    }
    const model = this.config.get<string>('REMBG_MODEL') ?? 'isnet-general-use';

    const form = new FormData();
    // نسخه‌های مختلف rembg مدل را یا از query یا از فیلد فرم می‌خوانند؛ هر دو را می‌فرستیم
    form.append('model', model);
    form.append(
      'file',
      new Blob([new Uint8Array(original)], { type: 'image/webp' }),
      'item.webp',
    );

    const res = await fetch(
      `${baseUrl}/api/remove?model=${encodeURIComponent(model)}`,
      { method: 'POST', body: form, signal: AbortSignal.timeout(90_000) },
    );
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`rembg ${res.status}: ${text.slice(0, 200)}`);
    }
    return Buffer.from(await res.arrayBuffer());
  }

  /**
   * عکس نهایی: برش دقیق دور لباس (اگر cutout داریم)، وسط‌چین روی بوم مربع شفاف، خروجی webp.
   */
  async render(source: Buffer, isCutout: boolean): Promise<RenderedImages> {
    let pipeline = sharp(source, { limitInputPixels: 80_000_000 });
    if (isCutout) {
      // نتیجهٔ rembg PNG با آلفا است؛ حاشیهٔ شفاف را می‌بُریم تا لباس کادر را پر کند
      pipeline = sharp(
        await pipeline.ensureAlpha().trim({ threshold: 8 }).toBuffer(),
      );
    }

    const { data, info } = await pipeline
      .resize({
        width: FULL_SIZE,
        height: FULL_SIZE,
        fit: 'inside',
        withoutEnlargement: false,
      })
      .toBuffer({ resolveWithObject: true });

    const padX = CANVAS_SIZE - info.width;
    const padY = CANVAS_SIZE - info.height;
    const background = isCutout
      ? { r: 0, g: 0, b: 0, alpha: 0 }
      : { r: 255, g: 255, b: 255, alpha: 1 };

    const full = await sharp(data)
      .extend({
        left: Math.floor(padX / 2),
        right: Math.ceil(padX / 2),
        top: Math.floor(padY / 2),
        bottom: Math.ceil(padY / 2),
        background,
      })
      .webp({ quality: 88, alphaQuality: 92 })
      .toBuffer();

    const thumb = await sharp(full)
      .resize({ width: THUMB_SIZE, height: THUMB_SIZE, fit: 'inside' })
      .webp({ quality: 80, alphaQuality: 85 })
      .toBuffer();

    return { full, thumb };
  }

  /** نسخهٔ کوچک روی زمینهٔ سفید برای ارسال به مدل vision (JPEG، سبک و بدون آلفا). */
  async forVision(image: Buffer): Promise<Buffer> {
    return sharp(image)
      .flatten({ background: '#ffffff' })
      .resize({ width: 512, height: 512, fit: 'inside' })
      .jpeg({ quality: 80 })
      .toBuffer();
  }
}

export class InvalidImageError extends Error {
  constructor() {
    super('فایل تصویر معتبر نیست');
  }
}
