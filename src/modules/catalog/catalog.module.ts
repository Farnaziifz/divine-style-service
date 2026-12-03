import { Module } from '@nestjs/common';
import { CqrsModule } from '@nestjs/cqrs';
import { JwtModule } from '@nestjs/jwt';
import { SharedModule } from '../shared/shared.module';
import { DiscountModule } from '../discount/discount.module';
import { PaymentModule } from '../payment/payment.module';
import { OrderModule } from '../order/order.module';
import { ContentCalendarModule } from '../content-calendar/content-calendar.module';
import { ReferralModule } from '../referral/referral.module';
import { WalletModule } from '../wallet/wallet.module';
import { LoyaltyModule } from '../loyalty/loyalty.module';

// Controllers
import { CollectionController } from './presentation/controllers/collection.controller';
import { CategoryController } from './presentation/controllers/category.controller';
import { ProductController } from './presentation/controllers/product.controller';
import { CatalogSpecificationController } from './presentation/controllers/catalog-specification.controller';
import { SizeController } from './presentation/controllers/size.controller';
import { BasketController } from './presentation/controllers/basket.controller';

// Repositories
import { PrismaCollectionRepository } from './infrastructure/persistence/prisma-collection.repository';
import { PrismaCategoryRepository } from './infrastructure/persistence/prisma-category.repository';
import { PrismaProductRepository } from './infrastructure/persistence/prisma-product.repository';
import { PrismaSpecificationRepository } from './infrastructure/persistence/prisma-specification.repository';

// Handlers - Collection
import { CreateCollectionHandler } from './application/commands/handlers/create-collection.handler';
import { UpdateCollectionHandler } from './application/commands/handlers/update-collection.handler';
import { DeleteCollectionHandler } from './application/commands/handlers/delete-collection.handler';
import { GetCollectionsHandler } from './application/queries/handlers/get-collections.handler';
import { GetCollectionHandler } from './application/queries/handlers/get-collection.handler';

// Handlers - Category
import { CreateCategoryHandler } from './application/commands/handlers/create-category.handler';
import { UpdateCategoryHandler } from './application/commands/handlers/update-category.handler';
import { DeleteCategoryHandler } from './application/commands/handlers/delete-category.handler';
import { GetCategoriesHandler } from './application/queries/handlers/get-categories.handler';
import { GetCategoryHandler } from './application/queries/handlers/get-category.handler';

// Handlers - Product
import { CreateProductHandler } from './application/commands/handlers/create-product.handler';
import { UpdateProductHandler } from './application/commands/handlers/update-product.handler';
import { DeleteProductHandler } from './application/commands/handlers/delete-product.handler';
import { GetProductsHandler } from './application/queries/handlers/get-products.handler';
import { GetProductHandler } from './application/queries/handlers/get-product.handler';

// Services
import { PricingService } from './application/services/pricing.service';
import { OutOfStockAlertService } from './application/services/out-of-stock-alert.service';
import { AdminProductListService } from './application/services/admin-product-list.service';

// Handlers - Specification
import { CreateSpecificationKeyHandler } from './application/commands/handlers/create-specification-key.handler';
import { UpdateSpecificationKeyHandler } from './application/commands/handlers/update-specification-key.handler';
import { DeleteSpecificationKeyHandler } from './application/commands/handlers/delete-specification-key.handler';
import { GetSpecificationKeysHandler } from './application/queries/handlers/get-specification-keys.handler';

@Module({
  imports: [
    SharedModule,
    CqrsModule,
    DiscountModule,
    PaymentModule,
    OrderModule,
    ContentCalendarModule,
    ReferralModule,
    WalletModule,
    LoyaltyModule,
    JwtModule.register({}),
  ],
  // Registered controllers
  controllers: [
    CollectionController,
    CategoryController,
    ProductController,
    CatalogSpecificationController,
    SizeController,
    BasketController,
  ],
  providers: [
    PricingService,
    OutOfStockAlertService,
    AdminProductListService,
    { provide: 'ICollectionRepository', useClass: PrismaCollectionRepository },
    { provide: 'ICategoryRepository', useClass: PrismaCategoryRepository },
    { provide: 'IProductRepository', useClass: PrismaProductRepository },
    {
      provide: 'ISpecificationRepository',
      useClass: PrismaSpecificationRepository,
    },

    // Collection Handlers
    CreateCollectionHandler,
    UpdateCollectionHandler,
    DeleteCollectionHandler,
    GetCollectionsHandler,
    GetCollectionHandler,

    // Category Handlers
    CreateCategoryHandler,
    UpdateCategoryHandler,
    DeleteCategoryHandler,
    GetCategoriesHandler,
    GetCategoryHandler,

    // Product Handlers
    CreateProductHandler,
    UpdateProductHandler,
    DeleteProductHandler,
    GetProductsHandler,
    GetProductHandler,

    // Specification Handlers
    CreateSpecificationKeyHandler,
    UpdateSpecificationKeyHandler,
    DeleteSpecificationKeyHandler,
    GetSpecificationKeysHandler,
  ],
  exports: [PricingService],
})
export class CatalogModule {}
