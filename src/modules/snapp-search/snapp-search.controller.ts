import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  Post,
  Query,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { SnappSearchService } from './snapp-search.service';

/** Public catalog only; never exposes purchase costs, customers or credentials. */
@ApiTags('Snapp Search Feed')
@Controller('snapp-search/products')
@Throttle({ default: { limit: 600, ttl: 60_000 } })
export class SnappSearchController {
  constructor(private readonly service: SnappSearchService) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  get(@Query() query: Record<string, unknown>) {
    return this.service.feed(query);
  }

  @Post()
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  post(@Body() body: unknown, @Query() query: Record<string, unknown>) {
    if (
      body !== undefined &&
      (!body || typeof body !== 'object' || Array.isArray(body))
    ) {
      throw new BadRequestException('Feed body must be an object');
    }
    return this.service.feed({
      ...query,
      ...((body as Record<string, unknown>) ?? {}),
    });
  }
}
