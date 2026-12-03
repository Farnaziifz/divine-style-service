import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ClosetCategory, ClosetSeason } from '@prisma/client';
import { CLOSET_COLORS, MAX_COLORS_PER_ITEM } from './closet.constants';

export interface ClosetTags {
  category?: ClosetCategory;
  colors: string[];
  seasons: ClosetSeason[];
  name?: string;
}

const PROMPT = `You are a fashion cataloguing assistant. Look at the single clothing/accessory item in the photo and answer with ONLY one raw JSON object, no code fence, no commentary:
{"category": one of ${Object.values(ClosetCategory).join('|')},
 "colors": up to ${MAX_COLORS_PER_ITEM} of ${CLOSET_COLORS.join('|')} (dominant first),
 "seasons": any of ${Object.values(ClosetSeason).join('|')} that suit it,
 "name": a short Persian product name, max 5 words (e.g. "مانتو کتان مشکی")}
MANTO = Iranian-style long coat/tunic worn over clothes. SCARF = shawl/headscarf. JEWELRY = earrings, necklaces, rings, bracelets.`;

@Injectable()
export class ClosetAiTaggingService {
  private readonly logger = new Logger(ClosetAiTaggingService.name);

  constructor(private readonly config: ConfigService) {}

  isConfigured(): boolean {
    return Boolean(this.config.get<string>('GAPGPT_API_KEY'));
  }

  /** بی‌صدا null برمی‌گرداند؛ تگ‌گذاری خودکار هرگز نباید ثبت لباس را خراب کند. */
  async tag(jpeg: Buffer): Promise<ClosetTags | null> {
    const apiKey = this.config.get<string>('GAPGPT_API_KEY');
    if (!apiKey) return null;
    const baseUrl = (
      this.config.get<string>('GAPGPT_BASE_URL') ?? 'https://api.gapgpt.app/v1'
    ).replace(/\/+$/, '');
    const model = this.config.get<string>('GAPGPT_VISION_MODEL') ?? 'gpt-4o';

    try {
      const res = await fetch(`${baseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          model,
          temperature: 0,
          max_tokens: 200,
          messages: [
            {
              role: 'user',
              content: [
                { type: 'text', text: PROMPT },
                {
                  type: 'image_url',
                  image_url: {
                    url: `data:image/jpeg;base64,${jpeg.toString('base64')}`,
                    detail: 'low',
                  },
                },
              ],
            },
          ],
        }),
        signal: AbortSignal.timeout(25_000),
      });
      if (!res.ok) {
        this.logger.warn(`AI tagging HTTP ${res.status}`);
        return null;
      }
      const json = await res.json();
      const content: string = json?.choices?.[0]?.message?.content ?? '';
      return this.parse(content);
    } catch (err) {
      this.logger.warn(`AI tagging failed: ${(err as Error).message}`);
      return null;
    }
  }

  private parse(content: string): ClosetTags | null {
    const cleaned = content
      .trim()
      .replace(/^```(?:json)?\s*/i, '')
      .replace(/```\s*$/i, '');
    let raw: any;
    try {
      raw = JSON.parse(cleaned);
    } catch {
      return null;
    }
    const categories = Object.values(ClosetCategory) as string[];
    const seasons = Object.values(ClosetSeason) as string[];
    const colorSet = CLOSET_COLORS as readonly string[];

    return {
      category: categories.includes(raw?.category) ? raw.category : undefined,
      colors: (Array.isArray(raw?.colors) ? raw.colors : [])
        .filter((c: unknown) => typeof c === 'string' && colorSet.includes(c))
        .slice(0, MAX_COLORS_PER_ITEM),
      seasons: (Array.isArray(raw?.seasons) ? raw.seasons : []).filter(
        (s: unknown) => typeof s === 'string' && seasons.includes(s),
      ),
      name:
        typeof raw?.name === 'string' && raw.name.trim()
          ? raw.name.trim().slice(0, 80)
          : undefined,
    };
  }
}
