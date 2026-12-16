import { Module } from '@nestjs/common';
import { NotificationsModule } from '../notifications/notifications.module';
import { OwnersModule } from '../owners/owners.module';
import { CustomersController } from './customers.controller';
import { CustomersService } from './customers.service';
import { WhatsappService } from './whatsapp.service';

@Module({
  imports: [NotificationsModule, OwnersModule],
  controllers: [CustomersController],
  providers: [CustomersService, WhatsappService],
})
export class CustomersModule {}
