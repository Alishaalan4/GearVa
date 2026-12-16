import { Module } from '@nestjs/common';
import { FilesModule } from '../files/files.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { OfferSendService } from './offer-send.service';
import { OffersController } from './offers.controller';
import { OffersService } from './offers.service';

/** Offers (flow.md 10): garage side in step 6.5, sending in 7.27; targeting in Phase 7. */
@Module({
  imports: [FilesModule, NotificationsModule],
  controllers: [OffersController],
  providers: [OffersService, OfferSendService],
})
export class OffersModule {}
