import {
  filterAndSortProducts,
  matchesSearch,
  normalizeText,
  ProductRow,
  stockSummary,
} from './admin-product-list.rules';

type V = [stock: number, size?: string, color?: string];

function row(
  id: string,
  variants: V[],
  extra: Partial<ProductRow> = {},
): ProductRow {
  return {
    id,
    title: id,
    code: 100,
    finalPrice: 1000,
    discountPrice: null,
    discountPercent: null,
    soldCount: 0,
    createdAt: new Date('2026-01-01'),
    variants: variants.map(([stock, size, color], i) => ({
      sku: `${id}-sku${i}`,
      size: size ?? null,
      color: color ?? null,
      stock,
    })),
    ...extra,
  };
}

const ids = (rows: ProductRow[]) => rows.map((r) => r.id);

const rows = [
  row('empty', [[0]], { finalPrice: 9000, soldCount: 99, createdAt: new Date('2026-05-01') }),
  row('small', [[2, 'S']], { finalPrice: 500, createdAt: new Date('2026-04-01') }),
  // مجموع بالا ولی هیچ واریانتی بزرگ نیست
  row('spread', [[4, 'S'], [4, 'M'], [4, 'L']], { finalPrice: 2000, createdAt: new Date('2026-03-01') }),
  // یک واریانت بزرگ
  row('deep', [[10, 'M'], [0, 'L']], { finalPrice: 3000, soldCount: 5, createdAt: new Date('2026-02-01') }),
  row('novariant', [], { finalPrice: 100 }),
];

describe('filterAndSortProducts', () => {
  it('defaults to most total stock first and sold-out last', () => {
    expect(ids(filterAndSortProducts(rows, {}))).toEqual([
      'spread', 'deep', 'small', 'empty', 'novariant',
    ]);
  });

  it('sorts by the biggest single variant', () => {
    expect(ids(filterAndSortProducts(rows, { sort: 'variant_stock_desc' }))).toEqual([
      'deep', 'spread', 'small', 'empty', 'novariant',
    ]);
  });

  it.each([
    ['price_desc', ['deep', 'spread', 'small', 'empty', 'novariant']],
    ['price_asc', ['small', 'spread', 'deep', 'novariant', 'empty']],
    ['stock_asc', ['small', 'deep', 'spread', 'empty', 'novariant']],
    ['newest', ['small', 'spread', 'deep', 'empty', 'novariant']],
    ['oldest', ['deep', 'spread', 'small', 'novariant', 'empty']],
    ['best_selling', ['deep', 'small', 'spread', 'empty', 'novariant']],
  ] as const)('keeps sold-out last when sorting by %s', (sort, expected) => {
    expect(ids(filterAndSortProducts(rows, { sort }))).toEqual(expected);
  });

  it.each([
    ['in_stock', ['spread', 'deep', 'small']],
    ['out_of_stock', ['empty', 'novariant']],
    ['low_stock', ['small']],
    ['partial', ['deep']],
  ] as const)('filters stock status %s', (stockStatus, expected) => {
    expect(ids(filterAndSortProducts(rows, { stockStatus }))).toEqual(expected);
  });

  it('computes stock only over the selected size', () => {
    expect(ids(filterAndSortProducts(rows, { size: 'M' }))).toEqual(['deep', 'spread']);
    expect(ids(filterAndSortProducts(rows, { size: 'L' }))).toEqual(['spread', 'deep']);
    expect(
      ids(filterAndSortProducts(rows, { size: 'L', stockStatus: 'in_stock' })),
    ).toEqual(['spread']);
  });

  it('combines size and colour on the same variant', () => {
    const data = [
      row('a', [[3, 'M', 'قرمز'], [0, 'L', 'آبی']]),
      row('b', [[3, 'L', 'قرمز']]),
    ];
    expect(ids(filterAndSortProducts(data, { size: 'M', color: 'قرمز' }))).toEqual(['a']);
    expect(ids(filterAndSortProducts(data, { size: 'M', color: 'آبی' }))).toEqual([]);
  });

  it('filters by discount', () => {
    const data = [row('full', [[1]]), row('off', [[1]], { discountPercent: 10 })];
    expect(ids(filterAndSortProducts(data, { hasDiscount: true }))).toEqual(['off']);
    expect(ids(filterAndSortProducts(data, { hasDiscount: false }))).toEqual(['full']);
  });

  it('does not mutate the input', () => {
    const before = ids(rows);
    filterAndSortProducts(rows, { sort: 'price_asc' });
    expect(ids(rows)).toEqual(before);
  });
});

describe('stockSummary', () => {
  it('treats negative stock as zero', () => {
    expect(stockSummary(row('x', [[-3], [5]])).total).toBe(5);
  });
});

describe('matchesSearch', () => {
  const product = row('p', [[1]], { title: 'گردنبند مروارید کلاسیک', code: 245 });
  product.variants[0].sku = 'pearl-necklace-ab12cd34';

  it.each([
    'گردنبند',
    'مروارید گردنبند',
    'گردن بند',
    'گردن‌بند',
    'كلاسيك',
    '245',
    '۲۴',
    'pearl',
    'AB12',
    '   ',
  ])('matches %s', (q) => {
    expect(matchesSearch(product, q)).toBe(true);
  });

  it.each(['انگشتر', 'گردنبند طلا', '45', 'ab'])('does not match %s', (q) => {
    expect(matchesSearch(product, q)).toBe(false);
  });

  it('normalizes Arabic letters and Persian digits', () => {
    expect(normalizeText('كيف ۱۲٣')).toBe('کیف 123');
  });
});
