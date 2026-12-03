/**
 * منطق خالص فیلتر و مرتب‌سازی لیست محصولات پنل ادمین.
 * مرتب‌سازی بر اساس مجموع/بیشینهٔ موجودی واریانت‌ها با orderBy پریسما ممکن نیست،
 * برای همین روی دادهٔ سبک همهٔ محصولات انجام می‌شود.
 */

export const ADMIN_PRODUCT_SORTS = [
  'stock_desc',
  'stock_asc',
  'variant_stock_desc',
  'price_desc',
  'price_asc',
  'newest',
  'oldest',
  'best_selling',
] as const;
export type AdminProductSort = (typeof ADMIN_PRODUCT_SORTS)[number];

export const ADMIN_STOCK_STATUSES = [
  'all',
  'in_stock',
  'out_of_stock',
  'low_stock',
  'partial',
] as const;
export type AdminStockStatus = (typeof ADMIN_STOCK_STATUSES)[number];

/** «کم‌موجودی»: مجموع موجودی بین ۱ و این عدد */
export const LOW_STOCK_THRESHOLD = 3;

export interface ProductRow {
  id: string;
  title: string;
  code: number;
  finalPrice: number;
  discountPrice: number | null;
  discountPercent: number | null;
  soldCount: number;
  createdAt: Date;
  /** فقط واریانت‌های حذف‌نشده */
  variants: Array<{
    sku: string;
    size: string | null;
    color: string | null;
    stock: number;
  }>;
}

export interface AdminProductCriteria {
  search?: string;
  stockStatus?: AdminStockStatus;
  size?: string;
  color?: string;
  hasDiscount?: boolean;
  sort?: AdminProductSort;
}

/** یکسان‌سازی حروف عربی/فارسی، ارقام و بزرگی/کوچکی حروف */
export function normalizeText(input: string): string {
  return input
    .replace(/[۰-۹]/g, (d) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d)))
    .replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)))
    .replace(/[يى]/g, 'ی')
    .replace(/ك/g, 'ک')
    .replace(/[أإآ]/g, 'ا')
    .toLowerCase()
    .trim();
}

const squash = (s: string) => s.replace(/[\s‌]+/g, '');

export function matchesSearch(row: ProductRow, search: string): boolean {
  const query = normalizeText(search);
  if (!query) return true;

  // نام: همهٔ کلمات باید باشند؛ فاصله و نیم‌فاصله نادیده گرفته می‌شود
  const title = squash(normalizeText(row.title));
  const tokens = query.split(/[\s‌]+/).filter(Boolean);
  if (tokens.every((t) => title.includes(t)) || title.includes(squash(query))) {
    return true;
  }

  // کد محصول
  if (/^\d+$/.test(query) && String(row.code).startsWith(query)) return true;

  // SKU (فقط عبارت‌های بلندتر، تا بخش تصادفی SKU نتیجهٔ بی‌ربط ندهد)
  return (
    query.length >= 4 &&
    row.variants.some((v) => v.sku.toLowerCase().includes(query))
  );
}

/** واریانت‌هایی که با فیلتر سایز/رنگ می‌خوانند؛ موجودی فقط روی همین‌ها حساب می‌شود */
function scopedVariants(row: ProductRow, criteria: AdminProductCriteria) {
  const size = criteria.size ? normalizeText(criteria.size) : null;
  const color = criteria.color ? normalizeText(criteria.color) : null;
  return row.variants.filter(
    (v) =>
      (!size || normalizeText(v.size ?? '') === size) &&
      (!color || normalizeText(v.color ?? '') === color),
  );
}

export function stockSummary(row: ProductRow, criteria: AdminProductCriteria = {}) {
  const variants = scopedVariants(row, criteria);
  const stocks = variants.map((v) => Math.max(0, v.stock));
  return {
    variantCount: variants.length,
    total: stocks.reduce((sum, s) => sum + s, 0),
    max: stocks.length ? Math.max(...stocks) : 0,
    hasSoldOutVariant: stocks.some((s) => s === 0),
  };
}

type Summary = ReturnType<typeof stockSummary>;

function matchesStockStatus(status: AdminStockStatus, s: Summary): boolean {
  switch (status) {
    case 'in_stock':
      return s.total > 0;
    case 'out_of_stock':
      return s.total === 0;
    case 'low_stock':
      return s.total > 0 && s.total <= LOW_STOCK_THRESHOLD;
    case 'partial':
      return s.total > 0 && s.hasSoldOutVariant;
    default:
      return true;
  }
}

const hasDiscount = (row: ProductRow) =>
  (row.discountPrice ?? 0) > 0 || (row.discountPercent ?? 0) > 0;

/**
 * فیلتر + مرتب‌سازی. در همهٔ مرتب‌سازی‌ها محصولات ناموجود آخر لیست می‌آیند.
 */
export function filterAndSortProducts<T extends ProductRow>(
  rows: T[],
  criteria: AdminProductCriteria,
): T[] {
  const sort = criteria.sort ?? 'stock_desc';
  const variantFilter = Boolean(criteria.size || criteria.color);

  const matched = rows
    .map((row) => ({ row, stock: stockSummary(row, criteria) }))
    .filter(
      ({ row, stock }) =>
        (!variantFilter || stock.variantCount > 0) &&
        (!criteria.search || matchesSearch(row, criteria.search)) &&
        (criteria.hasDiscount === undefined ||
          hasDiscount(row) === criteria.hasDiscount) &&
        matchesStockStatus(criteria.stockStatus ?? 'all', stock),
    );

  type Entry = (typeof matched)[number];
  const newestFirst = (a: Entry, b: Entry) =>
    b.row.createdAt.getTime() - a.row.createdAt.getTime();

  const comparators: Record<AdminProductSort, (a: Entry, b: Entry) => number> = {
    stock_desc: (a, b) => b.stock.total - a.stock.total,
    stock_asc: (a, b) => a.stock.total - b.stock.total,
    variant_stock_desc: (a, b) =>
      b.stock.max - a.stock.max || b.stock.total - a.stock.total,
    price_desc: (a, b) => b.row.finalPrice - a.row.finalPrice,
    price_asc: (a, b) => a.row.finalPrice - b.row.finalPrice,
    newest: newestFirst,
    oldest: (a, b) => -newestFirst(a, b),
    best_selling: (a, b) => b.row.soldCount - a.row.soldCount,
  };

  return matched
    .sort(
      (a, b) =>
        Number(a.stock.total === 0) - Number(b.stock.total === 0) ||
        comparators[sort](a, b) ||
        newestFirst(a, b) ||
        a.row.id.localeCompare(b.row.id),
    )
    .map(({ row }) => row);
}
