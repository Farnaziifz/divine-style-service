import { Injectable } from '@nestjs/common';
import { PrismaService } from '../shared/prisma/prisma.service';
import {
  CLOSET_DEFAULT_MAX_ITEMS,
  CLOSET_SETTING_KEYS,
} from './closet.constants';

export interface ClosetSettings {
  enabled: boolean;
  maxItemsPerUser: number;
  aiTagging: boolean;
}

const CACHE_TTL_MS = 30_000;

@Injectable()
export class ClosetSettingsService {
  private cache: { value: ClosetSettings; at: number } | null = null;

  constructor(private readonly prisma: PrismaService) {}

  async get(): Promise<ClosetSettings> {
    if (this.cache && Date.now() - this.cache.at < CACHE_TTL_MS) {
      return this.cache.value;
    }
    const rows = await this.prisma.siteSetting.findMany({
      where: { key: { in: Object.values(CLOSET_SETTING_KEYS) } },
    });
    const map = new Map(rows.map((r) => [r.key, r.value]));

    const maxRaw = Number(map.get(CLOSET_SETTING_KEYS.maxItemsPerUser));
    const value: ClosetSettings = {
      enabled: (map.get(CLOSET_SETTING_KEYS.enabled) ?? 'true') !== 'false',
      maxItemsPerUser:
        Number.isInteger(maxRaw) && maxRaw > 0 ? maxRaw : CLOSET_DEFAULT_MAX_ITEMS,
      // پیش‌فرض خاموش: هزینهٔ vision API دارد، ادمین آگاهانه روشنش کند
      aiTagging: (map.get(CLOSET_SETTING_KEYS.aiTagging) ?? 'false') === 'true',
    };
    this.cache = { value, at: Date.now() };
    return value;
  }

  async update(patch: Partial<ClosetSettings>): Promise<ClosetSettings> {
    const entries: [string, string][] = [];
    if (patch.enabled !== undefined)
      entries.push([CLOSET_SETTING_KEYS.enabled, String(patch.enabled)]);
    if (patch.maxItemsPerUser !== undefined)
      entries.push([
        CLOSET_SETTING_KEYS.maxItemsPerUser,
        String(patch.maxItemsPerUser),
      ]);
    if (patch.aiTagging !== undefined)
      entries.push([CLOSET_SETTING_KEYS.aiTagging, String(patch.aiTagging)]);

    await this.prisma.$transaction(
      entries.map(([key, value]) =>
        this.prisma.siteSetting.upsert({
          where: { key },
          create: { key, value },
          update: { value },
        }),
      ),
    );
    this.cache = null;
    return this.get();
  }
}
