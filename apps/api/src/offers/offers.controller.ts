import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Res,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { Throttle } from '@nestjs/throttler';
import {
  OFFER_IMAGE_MAX_BYTES,
  type OfferAudience,
  type OfferSent,
  type OfferItem,
  type Paginated,
  createOfferSchema,
  offerAudienceQuerySchema,
  offerListQuerySchema,
  sendOfferSchema,
  updateOfferSchema,
} from '@gearva/contracts';
import type { Response } from 'express';
import { createZodDto } from 'nestjs-zod';
import { Audit } from '../audit/audit.decorator';
import { Roles } from '../auth/staff-access.decorators';
import { OfferSendService } from './offer-send.service';
import { OffersService } from './offers.service';

class CreateOfferDto extends createZodDto(createOfferSchema) {}
class UpdateOfferDto extends createZodDto(updateOfferSchema) {}
class OfferAudienceQueryDto extends createZodDto(offerAudienceQuerySchema) {}
class SendOfferDto extends createZodDto(sendOfferSchema) {}
class OfferListQueryDto extends createZodDto(offerListQuerySchema) {}

/** flow.md 1: "Offers and broadcasts" are for OWNER and MANAGER. */
@Controller('v1/offers')
@Roles('OWNER', 'MANAGER')
export class OffersController {
  constructor(
    private readonly offers: OffersService,
    private readonly sending: OfferSendService,
  ) {}

  @Get()
  list(@Query() query: OfferListQueryDto): Promise<Paginated<OfferItem>> {
    return this.offers.list(query);
  }

  @Post()
  @Audit('offer.create', 'offer')
  create(@Body() body: CreateOfferDto): Promise<OfferItem> {
    return this.offers.create(body);
  }

  @Get(':offerId')
  detail(@Param('offerId', ParseUUIDPipe) offerId: string): Promise<OfferItem> {
    return this.offers.detail(offerId);
  }

  @Patch(':offerId')
  @Audit('offer.update', 'offer')
  update(
    @Param('offerId', ParseUUIDPipe) offerId: string,
    @Body() body: UpdateOfferDto,
  ): Promise<OfferItem> {
    return this.offers.update(offerId, body);
  }

  /** Step 7.27 (flow.md 10): who would get it, before sending. */
  @Get(':offerId/audience')
  audience(
    @Param('offerId', ParseUUIDPipe) offerId: string,
    @Query() query: OfferAudienceQueryDto,
  ): Promise<OfferAudience> {
    return this.sending.audience(offerId, query);
  }

  @Post(':offerId/send')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Audit('offer.send', 'offer')
  send(
    @Param('offerId', ParseUUIDPipe) offerId: string,
    @Body() body: SendOfferDto,
  ): Promise<OfferSent> {
    return this.sending.send(offerId, body);
  }

  @Get(':offerId/image')
  async image(
    @Param('offerId', ParseUUIDPipe) offerId: string,
    @Res() res: Response,
  ): Promise<void> {
    const { bytes, mimeType } = await this.offers.image(offerId);
    res.set({ 'Content-Type': mimeType, 'X-Content-Type-Options': 'nosniff' }).send(bytes);
  }

  @Post(':offerId/image')
  @HttpCode(HttpStatus.OK)
  @Audit('offer.image', 'offer')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: OFFER_IMAGE_MAX_BYTES } }))
  saveImage(
    @Param('offerId', ParseUUIDPipe) offerId: string,
    @UploadedFile() file: { buffer: Buffer } | undefined,
  ): Promise<OfferItem> {
    return this.offers.saveImage(offerId, file?.buffer ?? Buffer.alloc(0));
  }
}
