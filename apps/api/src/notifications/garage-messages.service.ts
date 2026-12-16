import { randomUUID } from 'node:crypto';
import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import { ERROR_CODES, type MessageChannel, type MessageTo } from '@gearva/contracts';
import type {
  GarageCustomer,
  Notification,
  NotificationType,
  Owner,
  TenantTx,
} from '@gearva/database';
import { AppException } from '../common/errors/app-exception';
import { type NewNotification, NotificationsService } from './notifications.service';

/** The template of everything staff write themselves (email and owner app). */
export const GARAGE_MESSAGE = 'garage-message';

type Customer = Pick<GarageCustomer, 'email'> & { owner: Owner };
type Ref = { refType: string; refId: string } | null;

export interface GarageMessage {
  garageId: string;
  branchId: string | null;
  customer: Customer;
  type: NotificationType;
  text: string;
  sendBy: MessageChannel[];
  /** what the owner app opens on a tap: vehicle, invoice, or nothing */
  appRef: Ref;
  emailRef: Ref;
  /** the reminder round this message is (flow.md 9.1): counted when the email is sent */
  round?: number;
}

/** Where a message to this customer can go (as this branch knows them, branch-scope.ts). */
export function messageTo(customer: Customer): MessageTo {
  return {
    phone: customer.owner.phone?.replace(/\D/g, '') || null,
    app: customer.owner.passwordHash !== null,
    email: customer.email,
  };
}

/**
 * Step 7.26 (flow.md 9.7): a message staff wrote or changed, sent by Gearva to the owner
 * app (inbox and push) and by email. WhatsApp is not here: staff send that themselves.
 * Staff chose to send it now, so it follows neither the daytime rule nor the monthly cap of
 * the automatic reminders (notifications.service.ts).
 */
@Injectable()
export class GarageMessagesService {
  private readonly logger = new Logger(GarageMessagesService.name);

  constructor(private readonly notifications: NotificationsService) {}

  /** Writes the rows in the caller's transaction; dispatch them after it commits. */
  async record(tx: TenantTx, m: GarageMessage): Promise<Notification[]> {
    const to = messageTo(m.customer);
    const missing = m.sendBy.filter((c) => (c === 'APP' ? !to.app : !to.email));
    if (missing.length > 0) {
      throw new AppException(
        HttpStatus.CONFLICT,
        ERROR_CODES.MESSAGE_CHANNEL_MISSING,
        `This customer cannot be reached by ${missing.join(' and ')}`,
      );
    }
    const garage = await tx.garage.findUniqueOrThrow({
      where: { id: m.garageId },
      select: { name: true, phone: true },
    });
    const rows: Notification[] = [];
    for (const channel of new Set(m.sendBy)) {
      const app = channel === 'APP';
      const input: NewNotification = {
        garageId: m.garageId,
        branchId: m.branchId,
        ownerId: m.customer.owner.id,
        channel: app ? 'IN_APP' : 'EMAIL',
        type: m.type,
        template: GARAGE_MESSAGE,
        locale: m.customer.owner.locale === 'en' ? 'en' : 'ar',
        recipient: app ? m.customer.owner.id : m.customer.email,
        payload: {
          garageName: garage.name,
          garagePhone: garage.phone,
          text: m.text,
          ...(m.round === undefined ? {} : { round: m.round }),
        },
        // every press is its own message
        dedupeKey: `MESSAGE:${randomUUID()}`,
        ...((app ? m.appRef : m.emailRef) ?? {}),
      };
      rows.push((await this.notifications.record(tx, input)).notification);
    }
    return rows;
  }

  async dispatch(rows: Notification[]): Promise<void> {
    for (const row of rows) {
      try {
        await this.notifications.dispatch(row);
      } catch (error) {
        // Saved: the hourly job queues it again (flow.md 9.4).
        this.logger.error(`Could not queue message ${row.id}`, error as Error);
      }
    }
  }
}
