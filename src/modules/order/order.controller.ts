import { financeSettings, money } from '../snapp-finance/snapp-finance.service';
import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  Param,
  Patch,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AuthGuard } from '@nestjs/passport';
import { OrderStatus } from '@prisma/client';
import { PrismaService } from '../shared/prisma/prisma.service';
import { PaginationDto } from '../shared/dtos/pagination.dto';
import { CreateOrderCommentDto } from './dtos/create-order-comment.dto';
import { UpdateOrderStatusDto } from './dtos/update-order-status.dto';
import {
  AdminUpdateOrderDto,
  AdminUpdateOrderItemDto,
} from './dtos/admin-edit-order.dto';
import { OrderAdminService } from './order-admin.service';

@ApiTags('Orders')
@Controller('orders')
export class OrderController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly orderAdmin: OrderAdminService,
  ) {}

  private hasPermission(user: any, permission: string) {
    return (
      Array.isArray(user?.permissions) && user.permissions.includes(permission)
    );
  }

  private canReadAllOrders(user: any) {
    return (
      user?.role === 'ADMIN' ||
      (user?.role === 'OPERATOR' && this.hasPermission(user, 'ORDERS_READ'))
    );
  }

  private canWriteOrders(user: any) {
    return (
      user?.role === 'ADMIN' ||
      (user?.role === 'OPERATOR' && this.hasPermission(user, 'ORDERS_WRITE'))
    );
  }

  private toNumber(value: any): number {
    if (typeof value === 'number') return value;
    if (typeof value === 'string') {
      const n = Number(value);
      return Number.isFinite(n) ? n : 0;
    }
    if (value && typeof value.toNumber === 'function') {
      const n = value.toNumber();
      return Number.isFinite(n) ? n : 0;
    }
    const n = Number(value);
    return Number.isFinite(n) ? n : 0;
  }

  /**
   * فروش و سود این سفارش با همان فرمول گزارش‌های فروش:
   * سود = مبلغ پرداختی − هزینه ارسال − بهای تمام‌شدهٔ آیتم‌ها − (هزینه بسته‌بندی تنظیمات × تعداد آیتم)
   */
  private async computeFinancials(order: any) {
    const setting = await this.prisma.siteSetting.findUnique({
      where: { key: 'PACKAGING_COST' },
      select: { value: true },
    });
    const packagingUnit = Number(setting?.value) || 0;
    const soldItems = order.orderStatus === OrderStatus.CANCELED ? [] : order.items;
    const quantity = soldItems.reduce((s: number, it: any) => s + it.quantity, 0);
    const costOfGoods = soldItems.reduce(
      (s: number, it: any) =>
        s + it.quantity * this.toNumber(it.costPrice ?? it.product?.costPrice),
      0,
    );
    const payable = this.toNumber(order.payableAmount);
    const shipping = this.toNumber(order.shippingCost);
    const total = this.toNumber(order.totalAmount);
    const discount = this.toNumber(order.discountAmount);
    const packaging = this.toNumber(order.packagingCost);
    let snappFeeAmount = 0;
    if (order.orderStatus !== OrderStatus.CANCELED && order.payments?.some((p: any) => p.provider === 'SNAPPPAY' && p.status === 'PAID' && !p.isDeleted)) {
      const [record, settings] = await Promise.all([
        this.prisma.snappFinanceRecord.findUnique({ where: { sourceKey: `order:${order.id}` } }),
        financeSettings(this.prisma),
      ]);
      snappFeeAmount = money(payable * Number(record?.feePercent ?? settings.feePercent) / 100);
    }
    return {
      itemsQuantity: quantity,
      costOfGoods,
      packagingCostForProfit: packagingUnit * quantity,
      snappFeeAmount,
      netProfit: order.orderStatus === OrderStatus.CANCELED
        ? 0
        : payable - shipping - costOfGoods - packagingUnit * quantity - snappFeeAmount,
      /** سهم کیف پول (در Order ذخیره نشده؛ از اختلاف مبالغ استخراج می‌شود) */
      walletApplied: Math.max(0, total - discount + shipping + packaging - payable),
    };
  }

  @Get()
  @UseGuards(AuthGuard('jwt'))
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Get all orders' })
  async findAll(
    @Req() req: any,
    @Query() pagination: PaginationDto,
    @Query('q') q?: string,
    @Query('userId') userId?: string,
    @Query('paymentProvider') paymentProvider?: string,
  ) {
    const page = pagination.page ?? 1;
    const limit = pagination.limit ?? 10;
    const skip = (page - 1) * limit;

    const where: any = { isDeleted: false };
    if (!this.canReadAllOrders(req.user)) {
      where.userId = req.user.id;
    } else if (userId) {
      where.userId = userId;
    }
    if (
      paymentProvider === 'SNAPPPAY' ||
      paymentProvider === 'ZARINPAL' ||
      paymentProvider === 'ZIBAL'
    ) {
      where.payments = {
        some: { provider: paymentProvider, isDeleted: false },
      };
    }
    const query = (q ?? '').trim();
    if (query) {
      where.OR = [
        { orderCode: { contains: query, mode: 'insensitive' } },
        { orderCode: { endsWith: query, mode: 'insensitive' } },
        // Snapp Pay transaction_id (the id shown to the customer on the result page)
        ...(this.canReadAllOrders(req.user)
          ? [
              {
                payments: {
                  some: {
                    isDeleted: false,
                    gatewayTransactionId: { contains: query },
                  },
                },
              },
            ]
          : []),
      ];
    }

    const [total, data] = await this.prisma.$transaction([
      this.prisma.order.count({ where }),
      this.prisma.order.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip,
        take: limit,
        include: {
          user: {
            select: {
              id: true,
              mobile: true,
              name: true,
              lastName: true,
            },
          },
          items: {
            where: { isDeleted: false },
            select: {
              id: true,
              productId: true,
              productVariantId: true,
              sku: true,
              title: true,
              quantity: true,
              unitPrice: true,
              unitDiscountPrice: true,
              createdAt: true,
              productVariant: {
                select: { color: true, size: true },
              },
            },
          },
          payments: {
            where: { isDeleted: false },
            orderBy: { createdAt: 'desc' },
            take: 1,
            select: {
              id: true,
              provider: true,
              status: true,
              amount: true,
              authority: true,
              refId: true,
              gatewayTransactionId: true,
              gatewayStatus: true,
              retryAt: true,
              createdAt: true,
              verifiedAt: true,
            },
          },
        },
      }),
    ]);

    return {
      data: data.map((o) => ({
        id: o.id,
        orderCode: o.orderCode,
        paymentStatus: o.paymentStatus === 'FAILED' && o.payments.some(p => p.retryAt)
          ? 'PENDING' : o.paymentStatus,
        orderStatus: o.orderStatus,
        totalAmount: this.toNumber(o.totalAmount),
        discountCode: o.discountCode,
        discountAmount: this.toNumber(o.discountAmount),
        packagingCost: this.toNumber(o.packagingCost),
        shippingCost: this.toNumber(o.shippingCost),
        shippingMethodId: o.shippingMethodId ?? null,
        shippingMethodTitle: o.shippingMethodTitle ?? null,
        shippingMethodPrice:
          typeof o.shippingMethodPrice === 'number'
            ? o.shippingMethodPrice
            : o.shippingMethodPrice != null
              ? this.toNumber(o.shippingMethodPrice)
              : null,
        payableAmount: this.toNumber(o.payableAmount),
        shippingAddress: o.shippingAddress,
        createdAt: o.createdAt,
        updatedAt: o.updatedAt,
        user: o.user,
        items: o.items.map((it) => ({
          id: it.id,
          productId: it.productId,
          productVariantId: it.productVariantId,
          sku: it.sku,
          title: it.title,
          color: it.productVariant?.color ?? null,
          size: it.productVariant?.size ?? null,
          quantity: it.quantity,
          unitPrice: this.toNumber(it.unitPrice),
          unitDiscountPrice:
            it.unitDiscountPrice != null
              ? this.toNumber(it.unitDiscountPrice)
              : null,
          createdAt: it.createdAt,
        })),
        payment: o.payments[0]
          ? {
              ...o.payments[0],
              amount: this.toNumber(o.payments[0].amount),
            }
          : null,
      })),
      meta: {
        total,
        page,
        limit,
        lastPage: Math.ceil(total / limit),
      },
    };
  }

  @Get(':orderCode')
  @UseGuards(AuthGuard('jwt'))
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Get order details by order code' })
  async findOneByCode(@Req() req: any, @Param('orderCode') orderCode: string) {
    const where: any = { isDeleted: false, orderCode };
    if (!this.canReadAllOrders(req.user)) {
      where.userId = req.user.id;
    }

    const order = await this.prisma.order.findFirst({
      where,
      include: {
        user: {
          select: {
            id: true,
            mobile: true,
            name: true,
            lastName: true,
          },
        },
        items: {
          where: { isDeleted: false },
          orderBy: { createdAt: 'asc' },
          select: {
            id: true,
            productId: true,
            productVariantId: true,
            sku: true,
            title: true,
            quantity: true,
            unitPrice: true,
            unitDiscountPrice: true,
            costPrice: true,
            createdAt: true,
            product: { select: { costPrice: true } },
            productVariant: {
              select: {
                images: true,
                color: true,
                size: true,
                product: {
                  select: {
                    images: true,
                  },
                },
              },
            },
          },
        },
        payments: {
          where: { isDeleted: false },
          orderBy: { createdAt: 'desc' },
          select: {
            id: true,
            provider: true,
            status: true,
            amount: true,
            authority: true,
            refId: true,
            gatewayTransactionId: true,
            gatewayStatus: true,
            retryAt: true,
            createdAt: true,
            verifiedAt: true,
          },
        },
        comments: {
          where: { isDeleted: false },
          orderBy: { createdAt: 'asc' },
          include: {
            authorUser: {
              select: {
                id: true,
                mobile: true,
                name: true,
                lastName: true,
              },
            },
          },
        },
      },
    });

    if (!order) {
      return null;
    }

    return {
      id: order.id,
      orderCode: order.orderCode,
      paymentStatus: order.paymentStatus === 'FAILED' && order.payments.some(p => p.retryAt)
          ? 'PENDING' : order.paymentStatus,
      orderStatus: order.orderStatus,
      totalAmount: this.toNumber(order.totalAmount),
      discountCode: order.discountCode,
      discountAmount: this.toNumber(order.discountAmount),
      packagingCost: this.toNumber(order.packagingCost),
      shippingCost: this.toNumber(order.shippingCost),
      shippingMethodId: order.shippingMethodId ?? null,
      shippingMethodTitle: order.shippingMethodTitle ?? null,
      shippingMethodPrice:
        typeof order.shippingMethodPrice === 'number'
          ? order.shippingMethodPrice
          : order.shippingMethodPrice != null
            ? this.toNumber(order.shippingMethodPrice)
            : null,
      payableAmount: this.toNumber(order.payableAmount),
      shippingAddress: order.shippingAddress,
      createdAt: order.createdAt,
      updatedAt: order.updatedAt,
      paidAt: order.paidAt,
      user: order.user,
      ...(this.canReadAllOrders(req.user)
        ? { financials: await this.computeFinancials(order) }
        : {}),
      items: order.items.map((it) => ({
        id: it.id,
        productId: it.productId,
        productVariantId: it.productVariantId,
        sku: it.sku,
        title: it.title,
        color: it.productVariant?.color ?? null,
        size: it.productVariant?.size ?? null,
        quantity: it.quantity,
        unitPrice: this.toNumber(it.unitPrice),
        unitDiscountPrice:
          it.unitDiscountPrice != null
            ? this.toNumber(it.unitDiscountPrice)
            : null,
        ...(this.canReadAllOrders(req.user)
          ? {
              costPrice: this.toNumber(it.costPrice ?? it.product?.costPrice),
            }
          : {}),
        imageUrl:
          it.productVariant?.images?.[0] ??
          it.productVariant?.product?.images?.[0] ??
          null,
        createdAt: it.createdAt,
      })),
      payments: order.payments.map((p) => ({
        ...p,
        amount: this.toNumber(p.amount),
      })),
      comments: order.comments.map((c) => ({
        id: c.id,
        orderId: c.orderId,
        authorRole: c.authorRole,
        authorUser: c.authorUser,
        parentId: c.parentId,
        message: c.message,
        createdAt: c.createdAt,
      })),
    };
  }

  @Get(':orderCode/comments')
  @UseGuards(AuthGuard('jwt'))
  @ApiBearerAuth()
  @ApiOperation({ summary: 'List order comments by order code' })
  async listComments(@Req() req: any, @Param('orderCode') orderCode: string) {
    const whereOrder: any = { isDeleted: false, orderCode };
    if (!this.canReadAllOrders(req.user)) {
      whereOrder.userId = req.user.id;
    }

    const order = await this.prisma.order.findFirst({
      where: whereOrder,
      select: { id: true },
    });
    if (!order) {
      throw new BadRequestException('Order not found');
    }

    const comments = await this.prisma.orderComment.findMany({
      where: { orderId: order.id, isDeleted: false },
      orderBy: { createdAt: 'asc' },
      include: {
        authorUser: {
          select: {
            id: true,
            mobile: true,
            name: true,
            lastName: true,
          },
        },
      },
    });

    return comments.map((c) => ({
      id: c.id,
      orderId: c.orderId,
      authorRole: c.authorRole,
      authorUser: c.authorUser,
      parentId: c.parentId,
      message: c.message,
      createdAt: c.createdAt,
    }));
  }

  @Post(':orderCode/comments')
  @UseGuards(AuthGuard('jwt'))
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Create order comment (admin or user)' })
  async createComment(
    @Req() req: any,
    @Param('orderCode') orderCode: string,
    @Body() dto: CreateOrderCommentDto,
  ) {
    const whereOrder: any = { isDeleted: false, orderCode };
    if (!this.canReadAllOrders(req.user)) {
      whereOrder.userId = req.user.id;
    }

    const order = await this.prisma.order.findFirst({
      where: whereOrder,
      select: { id: true },
    });
    if (!order) {
      throw new BadRequestException('Order not found');
    }

    let parentId: string | null = null;
    if (dto.parentId) {
      const parent = await this.prisma.orderComment.findFirst({
        where: {
          id: dto.parentId,
          orderId: order.id,
          isDeleted: false,
        },
        select: { id: true },
      });
      if (!parent) {
        throw new BadRequestException('Parent comment not found');
      }
      parentId = parent.id;
    }

    const created = await this.prisma.orderComment.create({
      data: {
        orderId: order.id,
        authorRole: req.user?.role ?? 'USER',
        authorUserId: req.user?.id ?? null,
        parentId,
        message: dto.message.trim(),
      },
      include: {
        authorUser: {
          select: {
            id: true,
            mobile: true,
            name: true,
            lastName: true,
          },
        },
      },
    });

    return {
      id: created.id,
      orderId: created.orderId,
      authorRole: created.authorRole,
      authorUser: created.authorUser,
      parentId: created.parentId,
      message: created.message,
      createdAt: created.createdAt,
    };
  }

  @Patch(':orderCode/status')
  @UseGuards(AuthGuard('jwt'))
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Admin: update order status' })
  async updateStatus(
    @Req() req: any,
    @Param('orderCode') orderCode: string,
    @Body() dto: UpdateOrderStatusDto,
  ) {
    if (!this.canWriteOrders(req.user)) {
      throw new BadRequestException('Forbidden');
    }

    const order = await this.prisma.order.findFirst({
      where: { isDeleted: false, orderCode },
      select: { id: true, paymentStatus: true, orderStatus: true },
    });
    if (!order) {
      throw new BadRequestException('Order not found');
    }

    if (dto.status === OrderStatus.PAID && order.paymentStatus !== 'PAID') {
      throw new BadRequestException('Cannot set PAID when payment is not PAID');
    }
    if (dto.status === OrderStatus.CANCELED) {
      await this.orderAdmin.assertNotSnappSettled(this.prisma, order.id);
    }

    const updated = await this.prisma.order.update({
      where: { id: order.id },
      data: { orderStatus: dto.status },
      select: { orderCode: true, orderStatus: true },
    });

    return updated;
  }

  private assertAdminWrite(req: any) {
    if (!this.canWriteOrders(req.user)) {
      throw new ForbiddenException('Forbidden');
    }
  }

  @Patch(':orderCode')
  @UseGuards(AuthGuard('jwt'))
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Admin: edit order-level fields (discount/shipping/packaging/address)' })
  async adminUpdateOrder(
    @Req() req: any,
    @Param('orderCode') orderCode: string,
    @Body() dto: AdminUpdateOrderDto,
  ) {
    this.assertAdminWrite(req);
    return this.orderAdmin.updateOrder(orderCode, dto, req.user?.id);
  }

  @Patch(':orderCode/items/:itemId')
  @UseGuards(AuthGuard('jwt'))
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Admin: edit one order item (quantity / unit price)' })
  async adminUpdateItem(
    @Req() req: any,
    @Param('orderCode') orderCode: string,
    @Param('itemId') itemId: string,
    @Body() dto: AdminUpdateOrderItemDto,
  ) {
    this.assertAdminWrite(req);
    return this.orderAdmin.updateItem(orderCode, itemId, dto, req.user?.id);
  }

  @Delete(':orderCode/items/:itemId')
  @UseGuards(AuthGuard('jwt'))
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Admin: remove one item from an order' })
  async adminDeleteItem(
    @Req() req: any,
    @Param('orderCode') orderCode: string,
    @Param('itemId') itemId: string,
    @Query('returnToStock') returnToStock?: string,
  ) {
    this.assertAdminWrite(req);
    return this.orderAdmin.deleteItem(orderCode, itemId, returnToStock === 'true', req.user?.id);
  }

  @Delete(':orderCode')
  @UseGuards(AuthGuard('jwt'))
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Admin only: delete an entire order' })
  async adminDeleteOrder(
    @Req() req: any,
    @Param('orderCode') orderCode: string,
    @Query('returnToStock') returnToStock?: string,
  ) {
    // حذف کل سفارش مخرب‌تر از ویرایش است؛ فقط ادمین (نه اپراتور)
    if (req.user?.role !== 'ADMIN') {
      throw new ForbiddenException('Forbidden');
    }
    return this.orderAdmin.deleteOrder(orderCode, returnToStock === 'true', req.user?.id);
  }
}
