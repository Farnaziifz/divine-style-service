export const CLOSET_COLORS = [
  'black',
  'white',
  'gray',
  'beige',
  'brown',
  'red',
  'pink',
  'orange',
  'yellow',
  'green',
  'olive',
  'blue',
  'navy',
  'purple',
  'gold',
  'silver',
  'multicolor',
] as const;

export const MAX_COLORS_PER_ITEM = 3;
export const MAX_OCCASIONS_PER_ITEM = 8;
export const MAX_OUTFIT_ITEMS = 12;
export const MIN_OUTFIT_ITEMS = 2;
export const MAX_OUTFITS_PER_USER = 500;
export const MAX_ENTRIES_PER_DAY = 4;
export const MAX_CALENDAR_RANGE_DAYS = 62;

export const CLOSET_FOLDER_ORIGINALS = 'closet-originals';
export const CLOSET_FOLDER_ITEMS = 'closet-items';
export const CLOSET_FOLDER_THUMBS = 'closet-thumbs';

/** حداکثر حجم عکس ورودی کمد (عکس‌های موبایل بزرگ‌اند؛ سمت سرور کوچک می‌شوند). */
export const CLOSET_MAX_UPLOAD_BYTES = 10 * 1024 * 1024;

/** کلیدهای SiteSetting برای تنظیمات کمد (از پنل ادمین قابل تغییر). */
export const CLOSET_SETTING_KEYS = {
  enabled: 'CLOSET_ENABLED',
  maxItemsPerUser: 'CLOSET_MAX_ITEMS_PER_USER',
  aiTagging: 'CLOSET_AI_TAGGING',
} as const;

export const CLOSET_DEFAULT_MAX_ITEMS = 300;
