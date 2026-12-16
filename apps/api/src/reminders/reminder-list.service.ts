import { HttpStatus, Injectable } from '@nestjs/common';
import {
  type DueReminderItem,
  ERROR_CODES,
  type MarkWhatsappSentResponse,
  type Paginated,
  type PaginationQuery,
  type ReminderAttentionItem,
  type SendReminderMessageInput,
  type SentMessage,
  dailyKmFor,
  fromKm,
} from '@gearva/contracts';
import { RequestContext } from '../common/context/request-context';
import { TenantDb } from '../common/db/tenant-db';
import { AppException } from '../common/errors/app-exception';
import { customerAt } from '../customers/branch-scope';
import { paginated, toSkipTake } from '../common/pagination';
import { fromDbDate } from '../maintenance/records.service';
import { GarageMessagesService, messageTo } from '../notifications/garage-messages.service';
import {
  type DueReminder,
  KINDS,
  type OpenReminder,
  REMINDER_REF,
  RemindersService,
  localeOf,
} from './reminders.service';

export function reminderNotFound(): AppException {
  return new AppException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Reminder not found');
}

/**
 * The WhatsApp list (flow.md 9.5): due reminders that email has not reached, and
 * "mark as sent", which counts the round like a sent email does.
 */
@Injectable()
export class ReminderListService {
  constructor(
    private readonly db: TenantDb,
    private readonly reminders: RemindersService,
    private readonly context: RequestContext,
    private readonly garageMessages: GarageMessagesService,
  ) {}

  /**
   * Due reminders whose customer has no email, or whose email of this round failed or
   * was skipped. A customer with an email whose email is waiting or sent is left out,
   * so they never get the same round twice.
   */
  async due(query: PaginationQuery): Promise<Paginated<DueReminderItem>> {
    const garageId = this.db.garageId;
    const open = await this.toSend(await this.reminders.dueNow());
    const garage = await this.db.run((tx) =>
      tx.garage.findUniqueOrThrow({ where: { id: garageId }, select: { name: true } }),
    );
    const { skip, take } = toSkipTake(query);
    const items = open
      .slice(skip, skip + take)
      .map((d) => this.toItem(d, garage.name, Boolean(d.customer.email)));
    return paginated(items, open.length, query);
  }

  /**
   * Step 7.14 (flow.md 9.7): every open service or recommended reminder that is due soon
   * or overdue, overdue first, then the soonest (its date, or the day the estimate reaches
   * its km). `round` is set when the reminder is on the WhatsApp list (9.5): due now
   * and not reached by email.
   */
  async attention(query: PaginationQuery): Promise<Paginated<ReminderAttentionItem>> {
    const garageId = this.db.garageId;
    const open = await this.reminders.needingAttention();
    const dueNow = open.flatMap((o) => (o.round === null ? [] : [{ ...o, round: o.round }]));
    const toSend = new Set((await this.toSend(dueNow)).map((d) => d.reminder.id));
    const garage = await this.db.run((tx) =>
      tx.garage.findUniqueOrThrow({
        where: { id: garageId },
        select: { name: true, settings: { select: { defaultDailyKm: true } } },
      }),
    );
    const daysLeft = (o: (typeof open)[number]) => {
      const km = o.reminder.kind === 'SERVICE_DUE' ? o.reminder.nextDueKm : null;
      const byKm =
        km === null
          ? Infinity
          : (km - o.estimatedKm) /
            dailyKmFor({
              avgDailyKm: o.vehicle.avgDailyKm === null ? null : Number(o.vehicle.avgDailyKm),
              garageDefaultDailyKm: garage.settings?.defaultDailyKm,
            });
      const date = fromDbDate(o.reminder.nextDueDate);
      const byDate =
        date === null ? Infinity : (Date.parse(`${date}T00:00:00Z`) - Date.now()) / 86_400_000;
      return Math.min(byKm, byDate);
    };
    const sorted = open
      .map((o) => ({ o, left: daysLeft(o) }))
      .sort(
        (a, b) =>
          Number(b.o.status === 'OVERDUE') - Number(a.o.status === 'OVERDUE') || a.left - b.left,
      )
      .map((x) => x.o);
    const { skip, take } = toSkipTake(query);
    const shown = sorted.slice(skip, skip + take);
    const lastSent = await this.lastSent(shown);
    const items = shown.map((o): ReminderAttentionItem => {
      const { reminder, vehicle, customer } = o;
      const unit = vehicle.distanceUnit;
      const custom = reminder.sourceRecord.customName;
      const dueKm = reminder.kind === 'SERVICE_DUE' ? reminder.nextDueKm : null;
      return {
        reminderId: reminder.id,
        kind: reminder.kind as ReminderAttentionItem['kind'],
        status: o.status as ReminderAttentionItem['status'],
        customer: { id: customer.id, name: customer.name, phone: customer.owner.phone },
        vehicle: {
          id: vehicle.id,
          plate: vehicle.plate,
          make: vehicle.make,
          model: vehicle.model,
          distanceUnit: unit,
        },
        serviceName: custom
          ? { en: custom, ar: custom }
          : { en: reminder.serviceType?.nameEn ?? '', ar: reminder.serviceType?.nameAr ?? '' },
        dueKm: dueKm === null ? null : Math.round(fromKm(dueKm, unit)),
        dueDate: fromDbDate(reminder.nextDueDate),
        estimatedKm: Math.round(fromKm(o.estimatedKm, unit)),
        round: toSend.has(reminder.id) ? o.round : null,
        emailFailed: toSend.has(reminder.id) && Boolean(customer.email),
        lastNotifiedAt: lastSent.get(reminder.id)?.toISOString() ?? null,
        message: {
          text: this.reminders.whatsappText(o, garage.name),
          locale: localeOf(customer.owner),
          to: messageTo(customer),
        },
      };
    });
    return paginated(items, sorted.length, query);
  }

  /**
   * When the customer last got a reminder for each of these, by any way: counted rounds,
   * and messages staff sent besides them (step 7.26), so nobody is reminded twice by
   * accident. A message is about the reminder, its car, or the customer in general.
   */
  private async lastSent(open: OpenReminder[]): Promise<Map<string, Date>> {
    const garageId = this.db.garageId;
    const refs = open.flatMap((o) => [o.reminder.id, o.vehicle.id, o.customer.id]);
    const rows = await this.db.run((tx) =>
      tx.notification.groupBy({
        by: ['refId'],
        where: {
          garageId,
          status: 'SENT',
          type: 'SERVICE_REMINDER',
          refId: { in: [...new Set(refs)] },
        },
        _max: { sentAt: true },
      }),
    );
    const byRef = new Map(rows.map((r) => [r.refId, r._max.sentAt]));
    return new Map(
      open.flatMap((o) => {
        const dates = [
          o.reminder.lastNotifiedAt,
          byRef.get(o.reminder.id),
          byRef.get(o.vehicle.id),
          byRef.get(o.customer.id),
        ].filter((d): d is Date => Boolean(d));
        if (dates.length === 0) return [];
        return [[o.reminder.id, new Date(Math.max(...dates.map((d) => d.getTime())))] as const];
      }),
    );
  }

  /**
   * The due reminders email has not reached: the customer has no email, or the email of
   * this round failed or was skipped (flow.md 9.5). A waiting or sent email keeps the
   * reminder off the list, so nobody gets the same round twice.
   */
  private async toSend(due: DueReminder[]): Promise<DueReminder[]> {
    const garageId = this.db.garageId;
    const withEmail = due.filter((d) => d.customer.email);
    if (withEmail.length === 0) return due;
    const emails = await this.db.run((tx) =>
      tx.notification.findMany({
        where: {
          garageId,
          dedupeKey: { in: withEmail.map((d) => `REMINDER:${d.reminder.id}:${d.round}:EMAIL`) },
        },
        select: { refId: true, status: true },
      }),
    );
    const emailStatus = new Map(emails.map((e) => [e.refId, e.status]));
    return due.filter((d) => {
      if (!d.customer.email) return true;
      const status = emailStatus.get(d.reminder.id);
      return status === 'FAILED' || status === 'SKIPPED';
    });
  }

  /**
   * Staff sent the round on WhatsApp: a SENT WhatsApp row in the log, and the round
   * counted. A round already counted (by email or an earlier click) changes nothing.
   */
  async markWhatsappSent(reminderId: string, round: number): Promise<MarkWhatsappSentResponse> {
    const garageId = this.db.garageId;
    const branchId = this.context.actor?.branchId;
    const counted = await this.db.run(async (tx) => {
      const reminder = await tx.reminder.findFirst({
        where: {
          id: reminderId,
          garageId,
          vehicle: { deletedAt: null },
          ...(branchId ? { sourceRecord: { branchId } } : {}),
        },
        include: {
          sourceRecord: { select: { branchId: true } },
          vehicle: { include: { customer: { include: { owner: true, branches: true } } } },
        },
      });
      if (!reminder) throw reminderNotFound();
      if (reminder.notifyCount >= round) return false;
      if (
        reminder.notifyCount !== round - 1 ||
        (reminder.status !== 'ACTIVE' && reminder.status !== 'SENT')
      ) {
        throw new AppException(
          HttpStatus.CONFLICT,
          ERROR_CODES.REMINDER_NOT_DUE,
          'This reminder round is not due',
        );
      }
      const customer = customerAt(reminder.vehicle.customer, reminder.sourceRecord.branchId);
      if (!customer.owner.phone) {
        throw new AppException(
          HttpStatus.CONFLICT,
          ERROR_CODES.CUSTOMER_PHONE_REQUIRED,
          'Add the customer’s phone number first',
        );
      }
      const now = new Date();
      await tx.notification.createMany({
        data: [
          {
            garageId,
            branchId: reminder.sourceRecord.branchId,
            channel: 'WHATSAPP',
            type: KINDS[reminder.kind].type,
            template: 'whatsapp-by-staff',
            locale: localeOf(customer.owner),
            recipient: customer.owner.phone,
            payload: { round },
            status: 'SENT',
            sentAt: now,
            dedupeKey: `REMINDER:${reminder.id}:${round}:WHATSAPP`,
            ownerId: customer.ownerId,
            refType: REMINDER_REF,
            refId: reminder.id,
          },
        ],
        skipDuplicates: true,
      });
      return this.reminders.countRound(tx, reminder.id, round);
    });
    return { id: reminderId, round, counted };
  }

  /**
   * Step 7.26: staff send the reminder themselves to the owner app and/or by email, with
   * the text as they left it. A round that is still to send is counted: at once for the app,
   * which cannot fail, and for an email when it is sent (as an automatic one, flow.md 9.1).
   */
  async sendMessage(reminderId: string, input: SendReminderMessageInput): Promise<SentMessage> {
    const garageId = this.db.garageId;
    const own = this.context.actor?.branchId;
    const rows = await this.db.run(async (tx) => {
      const reminder = await tx.reminder.findFirst({
        where: {
          id: reminderId,
          garageId,
          status: { in: ['ACTIVE', 'SENT'] },
          // someone who asked for no reminders gets none by hand either
          vehicle: { deletedAt: null, customer: { deletedAt: null, remindersOptOut: false } },
          ...(own ? { sourceRecord: { branchId: own } } : {}),
        },
        include: {
          sourceRecord: { select: { branchId: true } },
          vehicle: { include: { customer: { include: { owner: true, branches: true } } } },
        },
      });
      if (!reminder) throw reminderNotFound();
      const { branchId } = reminder.sourceRecord;
      const recorded = await this.garageMessages.record(tx, {
        garageId,
        branchId,
        customer: customerAt(reminder.vehicle.customer, branchId),
        type: KINDS[reminder.kind].type,
        text: input.text,
        sendBy: input.sendBy,
        appRef: { refType: 'vehicle', refId: reminder.vehicleId },
        emailRef: { refType: REMINDER_REF, refId: reminder.id },
        round: input.round,
      });
      if (input.round !== undefined && input.sendBy.includes('APP')) {
        await this.reminders.countRound(tx, reminder.id, input.round);
      }
      return recorded;
    });
    await this.garageMessages.dispatch(rows);
    return { id: reminderId, notificationIds: rows.map((r) => r.id) };
  }

  private toItem(d: DueReminder, garageName: string, hasEmail: boolean): DueReminderItem {
    const { reminder, vehicle, customer } = d;
    const custom = reminder.sourceRecord.customName;
    return {
      reminderId: reminder.id,
      round: d.round,
      kind: reminder.kind,
      customer: { id: customer.id, name: customer.name, phone: customer.owner.phone },
      vehicle: {
        id: vehicle.id,
        plate: vehicle.plate,
        make: vehicle.make,
        model: vehicle.model,
        distanceUnit: vehicle.distanceUnit,
      },
      serviceName: custom
        ? { en: custom, ar: custom }
        : { en: reminder.serviceType?.nameEn ?? '', ar: reminder.serviceType?.nameAr ?? '' },
      dueKm: reminder.kind === 'SERVICE_DUE' ? reminder.nextDueKm : null,
      dueDate: fromDbDate(reminder.nextDueDate),
      estimatedKm: d.estimatedKm,
      lastNotifiedAt: reminder.lastNotifiedAt?.toISOString() ?? null,
      emailFailed: hasEmail,
      whatsappUrl: this.reminders.whatsappUrl(d, garageName),
    };
  }
}
