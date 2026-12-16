import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import {
  type DueReminderItem,
  type MarkWhatsappSentResponse,
  type Paginated,
  type ReminderAttentionItem,
  type SentMessage,
  markWhatsappSentSchema,
  sendReminderMessageSchema,
} from '@gearva/contracts';
import { createZodDto } from 'nestjs-zod';
import { Audit } from '../audit/audit.decorator';
import { Roles } from '../auth/staff-access.decorators';
import { PaginationQueryDto } from '../common/pagination';
import { ReminderListService } from './reminder-list.service';

class SendReminderMessageDto extends createZodDto(sendReminderMessageSchema) {}
class MarkWhatsappSentDto extends createZodDto(markWhatsappSentSchema) {}

/** flow.md 9.5: the WhatsApp list, for the owner, managers and receptionists (flow.md 1). */
@Controller('v1/reminders')
export class RemindersController {
  constructor(private readonly list: ReminderListService) {}

  @Get('due')
  @Roles('OWNER', 'MANAGER', 'RECEPTIONIST')
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  due(@Query() query: PaginationQueryDto): Promise<Paginated<DueReminderItem>> {
    return this.list.due(query);
  }

  /** Step 7.14 (flow.md 9.7): due soon or overdue, with the ready WhatsApp message. */
  @Get('attention')
  @Roles('OWNER', 'MANAGER', 'RECEPTIONIST')
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  attention(@Query() query: PaginationQueryDto): Promise<Paginated<ReminderAttentionItem>> {
    return this.list.attention(query);
  }

  /** Step 7.26 (flow.md 9.8): staff send it to the owner app and/or by email. */
  @Post(':reminderId/message')
  @HttpCode(HttpStatus.OK)
  @Roles('OWNER', 'MANAGER', 'RECEPTIONIST')
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @Audit('reminder.message', 'reminder')
  sendMessage(
    @Param('reminderId', ParseUUIDPipe) reminderId: string,
    @Body() body: SendReminderMessageDto,
  ): Promise<SentMessage> {
    return this.list.sendMessage(reminderId, body);
  }

  @Post(':reminderId/whatsapp-sent')
  @HttpCode(HttpStatus.OK)
  @Roles('OWNER', 'MANAGER', 'RECEPTIONIST')
  @Audit('reminder.whatsapp_sent', 'reminder')
  markWhatsappSent(
    @Param('reminderId', ParseUUIDPipe) reminderId: string,
    @Body() body: MarkWhatsappSentDto,
  ): Promise<MarkWhatsappSentResponse> {
    return this.list.markWhatsappSent(reminderId, body.round);
  }
}
