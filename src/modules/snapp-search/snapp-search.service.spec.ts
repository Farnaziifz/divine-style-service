import { BadRequestException } from '@nestjs/common';
import { SnappSearchService } from './snapp-search.service';

const product = () => ({
  id: '9e363daf-99c4-4716-a586-62ce80bc33dc',
  code: 4076,
  slug: 'earring',
  title: 'گوشواره سه سنگ',
  description: '<p>گوشواره استیل</p>',
  finalPrice: '1000000',
  discountPrice: '850000',
  images: ['/upload/main.jpg', '/upload/main.jpg'],
  specifications: {
    material: 'استیل',
    brand: 'Test',
    care: ['خشک نگهداری شود'],
  },
  categoryId: 'earrings',
  updatedAt: new Date('2026-12-22T00:00:00Z'),
  variants: [
    {
      stock: 1,
      color: 'طلایی',
      size: null,
      images: ['/upload/detail.jpg'],
      updatedAt: new Date('2026-12-22T01:00:00Z'),
    },
  ],
});

function fixture(rows = [product()], count = rows.length) {
  const db = {
    product: {
      findMany: jest.fn().mockResolvedValue(rows),
      count: jest.fn().mockResolvedValue(count),
    },
    category: {
      findMany: jest.fn().mockResolvedValue([
        { id: 'earrings', title: 'گوشواره', parentId: 'accessories' },
        { id: 'accessories', title: 'اکسسوری', parentId: null },
      ]),
    },
    specificationKey: {
      findMany: jest
        .fn()
        .mockResolvedValue([{ key: 'material', label: 'جنس' }]),
    },
  };
  return { db, service: new SnappSearchService(db as any) };
}

describe('Snapp Search catalog feed', () => {
  const oldFrontend = process.env.FRONTEND_URL;
  const oldBackend = process.env.BACKEND_URL;
  beforeEach(() => {
    process.env.FRONTEND_URL = 'https://d-style.ir/';
    process.env.BACKEND_URL = 'https://api.d-style.ir/';
  });
  afterAll(() => {
    if (oldFrontend === undefined) delete process.env.FRONTEND_URL;
    else process.env.FRONTEND_URL = oldFrontend;
    if (oldBackend === undefined) delete process.env.BACKEND_URL;
    else process.env.BACKEND_URL = oldBackend;
  });

  it('exports public prices in toman with category ancestry and absolute, deduplicated images', async () => {
    const { db, service } = fixture();
    const feed = await service.feed({ include_content: true });
    expect(feed).toMatchObject({
      currency: 'IRT',
      count: 1,
      max_pages: 1,
      next_page: null,
    });
    expect(feed.products[0]).toMatchObject({
      id: 4076,
      regular_price: 1000000,
      sale_price: 850000,
      availability: 'instock',
      link: 'https://d-style.ir/fa/product/9e363daf-99c4-4716-a586-62ce80bc33dc',
      category: ['اکسسوری', 'گوشواره'],
      image_link: [
        'https://api.d-style.ir/upload/main.jpg',
        'https://api.d-style.ir/upload/detail.jpg',
      ],
      description: { جنس: 'استیل', رنگ: ['طلایی'] },
      short_description: 'گوشواره استیل',
      content: '<p>گوشواره استیل</p>',
      updated_at: '2026-12-22T01:00:00.000Z',
    });
    const query = db.product.findMany.mock.calls[0][0];
    expect(query.where).toMatchObject({ isDeleted: false, isActive: true });
    expect(query.select.variants.where).toEqual({ isDeleted: false });
    expect(query.select.costPrice).toBeUndefined();
  });

  it('retains sold-out products and uses regular price when there is no discount', async () => {
    const row = product();
    row.discountPrice = null;
    row.variants[0].stock = 0;
    const { service } = fixture([row]);
    const result = (await service.feed()).products[0];
    expect(result.availability).toBe('outofstock');
    expect(result.sale_price).toBe(result.regular_price);
    expect(result).not.toHaveProperty('content');
    expect(result).not.toHaveProperty('shipping_cost');
  });

  it('supports pagination and the size alias without silently limiting the catalog', async () => {
    const { service, db } = fixture([], 1201);
    const result = await service.feed({ page: '3', size: '100' });
    expect(result).toMatchObject({
      count: 1201,
      max_pages: 13,
      current_page: 3,
      next_page: 4,
    });
    expect(db.product.findMany.mock.calls[0][0]).toMatchObject({
      skip: 200,
      take: 100,
      orderBy: { code: 'desc' },
    });
  });

  it('looks up products by returned numeric ID, UUID, or slug', async () => {
    const { service, db } = fixture();
    await service.feed({ products: '4076' });
    expect(db.product.findMany.mock.calls[0][0].where.OR).toContainEqual({
      code: { in: [4076] },
    });
    await service.feed({ id: product().id });
    expect(db.product.findMany.mock.calls[1][0].where.OR).toContainEqual({
      id: { in: [product().id] },
    });
    await service.feed({ slugs: 'earring' });
    expect(db.product.findMany.mock.calls[2][0].where.slug).toEqual({
      in: ['earring'],
    });
  });

  it.each([
    { page: 0 },
    { limit: 501 },
    { size: 'no' },
    { products: 'bad-id' },
    { products: '99999999999999999999' },
    { products: '4076', slugs: 'earring' },
    { include_content: 'yes' },
    { slugs: ['earring'] },
  ])('rejects invalid or unbounded requests: %j', async (input) => {
    const { service, db } = fixture();
    await expect(service.feed(input)).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(db.product.findMany).not.toHaveBeenCalled();
  });
});
