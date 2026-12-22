import { BadRequestException, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../shared/prisma/prisma.service';

const PRODUCT_SELECT = {
  id: true,
  code: true,
  slug: true,
  title: true,
  description: true,
  images: true,
  finalPrice: true,
  discountPrice: true,
  specifications: true,
  categoryId: true,
  updatedAt: true,
  variants: {
    where: { isDeleted: false },
    select: {
      stock: true,
      size: true,
      color: true,
      images: true,
      updatedAt: true,
    },
  },
} satisfies Prisma.ProductSelect;

type FeedProduct = Prisma.ProductGetPayload<{ select: typeof PRODUCT_SELECT }>;

function integer(
  value: unknown,
  fallback: number,
  max: number,
  name: string,
): number {
  if (value === undefined) return fallback;
  if (
    (typeof value !== 'string' && typeof value !== 'number') ||
    !/^\d+$/.test(String(value))
  ) {
    throw new BadRequestException(`${name} must be a positive integer`);
  }
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n < 1 || n > max) {
    throw new BadRequestException(`${name} must be between 1 and ${max}`);
  }
  return n;
}

function list(value: unknown, name: string): string[] {
  if (value === undefined || value === '') return [];
  if (typeof value !== 'string' || value.length > 20_000) {
    throw new BadRequestException(`${name} must be a comma-separated string`);
  }
  const values = [
    ...new Set(
      value
        .split(',')
        .map((v) => v.trim())
        .filter(Boolean),
    ),
  ];
  if (values.length > 100)
    throw new BadRequestException(`${name} accepts at most 100 values`);
  return values;
}

@Injectable()
export class SnappSearchService {
  constructor(private readonly prisma: PrismaService) {}

  async feed(input: Record<string, unknown> = {}) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
      throw new BadRequestException('Feed parameters must be an object');
    }
    const page = integer(input.page, 1, 1_000_000, 'page');
    const limit = integer(input.limit ?? input.size, 100, 500, 'limit');
    const products = list(input.products ?? input.id, 'products');
    const slugs = list(input.slugs ?? input.slug, 'slugs');
    if (products.length && slugs.length)
      throw new BadRequestException('Use products or slugs, not both');
    const content = input.include_content;
    if (
      content !== undefined &&
      ![true, false, 'true', 'false', 1, 0, '1', '0'].some(
        (value) => value === content,
      )
    ) {
      throw new BadRequestException('include_content must be a boolean');
    }
    const includeContent =
      content === true ||
      content === 'true' ||
      content === 1 ||
      content === '1';
    const where: Prisma.ProductWhereInput = {
      isDeleted: false,
      isActive: true,
    };
    if (products.length) {
      const codes = products.filter((v) => /^\d+$/.test(v)).map(Number);
      const ids = products.filter((v) =>
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
          v,
        ),
      );
      if (
        codes.some((v) => !Number.isSafeInteger(v) || v > 2147483647) ||
        codes.length + ids.length !== products.length
      ) {
        throw new BadRequestException(
          'products must contain product codes or UUIDs',
        );
      }
      where.OR = [{ code: { in: codes } }, { id: { in: ids } }];
    } else if (slugs.length) {
      where.slug = { in: slugs };
    }

    const [rows, count, categories, specKeys] = await Promise.all([
      this.prisma.product.findMany({
        where,
        select: PRODUCT_SELECT,
        orderBy: { code: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.prisma.product.count({ where }),
      this.prisma.category.findMany({
        where: { isDeleted: false },
        select: { id: true, title: true, parentId: true },
      }),
      this.prisma.specificationKey.findMany({
        where: { isDeleted: false },
        select: { key: true, label: true },
      }),
    ]);
    const categoryMap = new Map(categories.map((c) => [c.id, c]));
    const labels = new Map(specKeys.map((k) => [k.key, k.label]));
    const maxPages = Math.ceil(count / limit);

    return {
      feed_version: 'divine-snapp-search-v1',
      currency: 'IRT',
      count,
      max_pages: maxPages,
      current_page: page,
      next_page: page < maxPages ? page + 1 : null,
      products: rows.map((product) => {
        const category: string[] = [];
        const seen = new Set<string>();
        let id = product.categoryId;
        while (id && !seen.has(id)) {
          seen.add(id);
          const current = categoryMap.get(id);
          if (!current) break;
          category.unshift(current.title);
          id = current.parentId;
        }
        return this.mapProduct(product, category, labels, includeContent);
      }),
    };
  }

  private mapProduct(
    product: FeedProduct,
    category: string[],
    labels: Map<string, string>,
    includeContent: boolean,
  ) {
    const site = (
      process.env.FRONTEND_URL?.trim() || 'https://d-style.ir'
    ).replace(/\/+$/, '');
    const api = (
      process.env.BACKEND_URL?.trim() || 'https://api.d-style.ir'
    ).replace(/\/+$/, '');
    const attributes: Record<string, string | number | boolean | string[]> = {};
    const specs =
      product.specifications &&
      typeof product.specifications === 'object' &&
      !Array.isArray(product.specifications)
        ? (product.specifications as Record<string, unknown>)
        : {};
    for (const [key, value] of Object.entries(specs)) {
      if (
        typeof value === 'string' ||
        typeof value === 'number' ||
        typeof value === 'boolean'
      )
        attributes[labels.get(key) ?? key] = value;
      else if (
        Array.isArray(value) &&
        value.every((v) => typeof v === 'string')
      )
        attributes[labels.get(key) ?? key] = value;
    }
    const colors = [
      ...new Set(
        product.variants.map((v) => v.color).filter((v): v is string => !!v),
      ),
    ];
    const sizes = [
      ...new Set(
        product.variants.map((v) => v.size).filter((v): v is string => !!v),
      ),
    ];
    if (colors.length) attributes['رنگ'] = colors;
    if (sizes.length) attributes['سایز'] = sizes;
    const images = [
      ...new Set([
        ...product.images,
        ...product.variants.flatMap((v) => v.images),
      ]),
    ].flatMap((image) => {
      try {
        const url = new URL(image, `${api}/`);
        return ['http:', 'https:'].includes(url.protocol)
          ? [url.toString()]
          : [];
      } catch {
        return [];
      }
    });
    const regularPrice = Math.round(Number(product.finalPrice));
    const salePrice =
      product.discountPrice == null
        ? regularPrice
        : Math.round(Number(product.discountPrice));
    const brand = specs.brand ?? specs['برند'];
    const gtin = specs.GTIN ?? specs.gtin;
    const description = product.description
      .replace(/<[^>]*>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    return {
      id: product.code,
      slug: product.slug,
      title: product.title,
      subtitle: '',
      link: `${site}/fa/product/${product.id}`,
      image_link: images,
      availability: product.variants.some((v) => v.stock > 0)
        ? 'instock'
        : 'outofstock',
      regular_price: regularPrice,
      sale_price: salePrice,
      category,
      brand: typeof brand === 'string' ? brand : '',
      ...(typeof gtin === 'string' ? { GTIN: gtin } : {}),
      short_description: description.slice(0, 500),
      description: attributes,
      ...(includeContent ? { content: product.description } : {}),
      ...(colors.length ? { color: colors } : {}),
      ...(sizes.length ? { size: sizes } : {}),
      updated_at: new Date(
        Math.max(
          product.updatedAt.getTime(),
          ...product.variants.map((v) => v.updatedAt.getTime()),
        ),
      ).toISOString(),
    };
  }
}
