import {
  Controller,
  Get,
  Post,
  Body,
  Patch,
  Param,
  Delete,
  UseGuards,
  Query,
  Req,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { Request } from 'express';
import { CommandBus, QueryBus } from '@nestjs/cqrs';
import { ApiTags, ApiBearerAuth, ApiOperation } from '@nestjs/swagger';
import { AuthGuard } from '@nestjs/passport';
import { JwtService } from '@nestjs/jwt';
import { CreateProductDto } from '../dtos/create-product.dto';
import { UpdateProductDto } from '../dtos/update-product.dto';
import { UpdateVariantStockDto } from '../dtos/update-variant-stock.dto';
import { ProductFilterDto } from '../dtos/product-filter.dto';
import { AdminProductListDto } from '../dtos/admin-product-list.dto';
import { AdminProductListService } from '../../application/services/admin-product-list.service';
import { CreateProductCommand } from '../../application/commands/create-product.command';
import { UpdateProductCommand } from '../../application/commands/update-product.command';
import { DeleteProductCommand } from '../../application/commands/delete-product.command';
import { GetProductsQuery } from '../../application/queries/get-products.query';
import { GetProductQuery } from '../../application/queries/get-product.query';
import { MinioService } from '../../../shared/minio/minio.service';
import { PrismaService } from '../../../shared/prisma/prisma.service';
import { PricingService } from '../../application/services/pricing.service';
import { getJwtAccessSecret } from '../../../auth/jwt-secrets';

@ApiTags('Products')
@Controller('products')
export class ProductController {
  constructor(
    private readonly commandBus: CommandBus,
    private readonly queryBus: QueryBus,
    private readonly minioService: MinioService,
    private readonly jwtService: JwtService,
    private readonly prisma: PrismaService,
    private readonly pricingService: PricingService,
    private readonly adminProductList: AdminProductListService,
  ) {}

  private assertCanWrite(req: any) {
    const isAdmin = req.user?.role === 'ADMIN';
    const isOperatorWithPermission =
      req.user?.role === 'OPERATOR' &&
      Array.isArray(req.user?.permissions) &&
      req.user.permissions.includes('PRODUCTS_WRITE');
    if (!isAdmin && !isOperatorWithPermission) {
      throw new ForbiddenException();
    }
  }

  // این روت‌ها public هستن (بدون گارد) تا فروشگاه بدون لاگین کار کنه؛
  // ولی اگه توکن معتبر ادمین/اپراتور بود، محصولات غیرفعال هم دیده بشن (برای مدیریت)
  private async isStaffRequest(req: Request): Promise<boolean> {
    const authHeader = req.headers['authorization'];
    if (!authHeader?.startsWith('Bearer ')) return false;
    const token = authHeader.slice(7);
    try {
      const payload = await this.jwtService.verifyAsync(token, {
        secret: getJwtAccessSecret(),
      });
      const user = await this.prisma.user.findUnique({
        where: { id: payload.sub },
      });
      return user?.role === 'ADMIN' || user?.role === 'OPERATOR';
    } catch {
      return false;
    }
  }

  @Post()
  @UseGuards(AuthGuard('jwt'))
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Create product' })
  async create(@Req() req: any, @Body() createProductDto: CreateProductDto) {
    this.assertCanWrite(req);
    return this.commandBus.execute(
      new CreateProductCommand(createProductDto, createProductDto.images),
    );
  }

  @Get()
  @ApiOperation({ summary: 'Get all products' })
  async findAll(@Query() filter: ProductFilterDto, @Req() req: Request) {
    const includeInactive = await this.isStaffRequest(req);
    return this.queryBus.execute(new GetProductsQuery(filter, includeInactive));
  }

  // جدا از GET /products تا با توکن منقضی ۴۰۱ بدهد (و پنل رفرش کند)،
  // نه اینکه بی‌صدا لیست عمومی (بدون ناموجودها) برگرداند
  @Get('admin-list')
  @UseGuards(AuthGuard('jwt'))
  @ApiBearerAuth()
  @ApiOperation({ summary: 'لیست محصولات پنل ادمین با فیلتر و مرتب‌سازی' })
  findAllForAdmin(@Req() req: any, @Query() filter: AdminProductListDto) {
    if (req.user?.role !== 'ADMIN' && req.user?.role !== 'OPERATOR') {
      throw new ForbiddenException();
    }
    return this.adminProductList.list(filter);
  }

  @Get('out-of-stock')
  @UseGuards(AuthGuard('jwt'))
  @ApiBearerAuth()
  @ApiOperation({ summary: 'لیست محصولاتی که موجودی هیچ واریانتی ندارند' })
  async findOutOfStock(@Req() req: any) {
    this.assertCanWrite(req);
    return this.prisma.product.findMany({
      where: {
        isActive: true,
        isDeleted: false,
        variants: { none: { isDeleted: false, stock: { gt: 0 } } },
      },
      orderBy: { outOfStockNotifiedAt: 'desc' },
      select: {
        id: true,
        title: true,
        code: true,
        images: true,
        outOfStockNotifiedAt: true,
        category: { select: { id: true, title: true } },
        variants: {
          where: { isDeleted: false },
          select: { id: true, sku: true, size: true, color: true, stock: true },
        },
      },
    });
  }

  @Post('recalculate-prices')
  @UseGuards(AuthGuard('jwt'))
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'به‌روزرسانی قیمت محصولاتی که موجودی دارند بر اساس تنظیمات قیمت‌گذاری فعلی',
  })
  async recalculatePrices(@Req() req: any) {
    this.assertCanWrite(req);
    const updatedCount = await this.pricingService.recalculateInStockProductPrices();
    return { updatedCount };
  }

  @Get(':id')
  @ApiOperation({ summary: 'Get product by id' })
  async findOne(@Param('id') id: string, @Req() req: Request) {
    const includeInactive = await this.isStaffRequest(req);
    return this.queryBus.execute(new GetProductQuery(id, includeInactive));
  }

  @Patch(':id')
  @UseGuards(AuthGuard('jwt'))
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Update product' })
  async update(
    @Param('id') id: string,
    @Req() req: any,
    @Body() updateProductDto: UpdateProductDto,
  ) {
    this.assertCanWrite(req);
    return this.commandBus.execute(
      new UpdateProductCommand(id, updateProductDto, updateProductDto.images),
    );
  }

  @Delete(':id')
  @UseGuards(AuthGuard('jwt'))
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Delete product' })
  remove(@Param('id') id: string, @Req() req: any) {
    this.assertCanWrite(req);
    return this.commandBus.execute(new DeleteProductCommand(id));
  }

  // مسیر جدا برای ویرایش موجودی یک واریانت، بدون درگیر شدن با منطق reconcile
  // آپدیت کامل محصول (که واریانت‌های ارسال‌نشده رو soft-delete می‌کنه)
  @Patch(':productId/variants/:variantId/stock')
  @UseGuards(AuthGuard('jwt'))
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Update a single variant stock (admin)' })
  async updateVariantStock(
    @Req() req: any,
    @Param('productId') productId: string,
    @Param('variantId') variantId: string,
    @Body() dto: UpdateVariantStockDto,
  ) {
    this.assertCanWrite(req);
    const variant = await this.prisma.productVariant.findFirst({
      where: { id: variantId, productId, isDeleted: false },
    });
    if (!variant) {
      throw new NotFoundException('واریانت یافت نشد');
    }
    return this.prisma.productVariant.update({
      where: { id: variantId },
      data: { stock: dto.stock },
    });
  }
}
