import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../../shared/prisma/prisma.service';
import { AdminProductListDto } from '../../presentation/dtos/admin-product-list.dto';
import { filterAndSortProducts, ProductRow } from './admin-product-list.rules';

@Injectable()
export class AdminProductListService {
  constructor(private readonly prisma: PrismaService) {}

  async list(filter: AdminProductListDto) {
    const where: Prisma.ProductWhereInput = { isDeleted: false };
    if (filter.categoryId) where.categoryId = filter.categoryId;
    if (filter.collectionId) {
      where.collections = { some: { id: filter.collectionId } };
    }
    if (filter.isFeatured !== undefined) where.isFeatured = filter.isFeatured;
    if (filter.showInIntro !== undefined) where.showInIntro = filter.showInIntro;
    if (filter.showInRack !== undefined) where.showInRack = filter.showInRack;
    if (filter.minPrice !== undefined || filter.maxPrice !== undefined) {
      where.finalPrice = { gte: filter.minPrice, lte: filter.maxPrice };
    }

    const [candidates, variantOptions] = await Promise.all([
      this.prisma.product.findMany({
        where,
        select: {
          id: true,
          title: true,
          code: true,
          finalPrice: true,
          discountPrice: true,
          discountPercent: true,
          soldCount: true,
          createdAt: true,
          variants: {
            where: { isDeleted: false },
            select: { sku: true, size: true, color: true, stock: true },
          },
        },
      }),
      this.prisma.productVariant.findMany({
        where: { isDeleted: false, product: { isDeleted: false } },
        select: { size: true, color: true },
        distinct: ['size', 'color'],
      }),
    ]);

    const rows: ProductRow[] = candidates.map((p) => ({
      ...p,
      finalPrice: Number(p.finalPrice),
      discountPrice: p.discountPrice === null ? null : Number(p.discountPrice),
    }));
    const sorted = filterAndSortProducts(rows, filter);

    const limit = filter.limit ?? 20;
    const total = sorted.length;
    const lastPage = Math.max(1, Math.ceil(total / limit));
    const page = Math.min(filter.page ?? 1, lastPage);
    const ids = sorted.slice((page - 1) * limit, page * limit).map((r) => r.id);

    const products = await this.prisma.product.findMany({
      where: { id: { in: ids } },
      include: { category: true, collections: true, variants: true },
    });
    const byId = new Map(products.map((p) => [p.id, p]));

    const unique = (values: Array<string | null>) =>
      [...new Set(values.filter((v): v is string => !!v?.trim()))].sort((a, b) =>
        a.localeCompare(b, 'fa', { numeric: true }),
      );

    return {
      data: ids.map((id) => byId.get(id)).filter((p) => p !== undefined),
      meta: { total, page, limit, lastPage },
      facets: {
        sizes: unique(variantOptions.map((v) => v.size)),
        colors: unique(variantOptions.map((v) => v.color)),
      },
    };
  }
}
