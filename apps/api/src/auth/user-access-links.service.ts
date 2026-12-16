import { HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import { ERROR_CODES, type LinkChannel, type LinkMessage } from '@gearva/contracts';
import type { Notification, Prisma } from '@gearva/database';
import { AppException } from '../common/errors/app-exception';
import { ENV, type Env } from '../config/env';
import { NotificationsService } from '../notifications/notifications.service';
import { whatsappLinkText } from '../notifications/templates/whatsapp-links';
import { RESET_LINK_HOURS, newAccessLink } from './access-links';

export interface LinkUser {
  id: string;
  garageId: string;
  name: string;
  email: string | null;
  phone: string | null;
  locale: string;
}

/** A saved link: the row to dispatch after commit, and the message when it is WhatsApp. */
export interface IssuedLink {
  notification: Notification;
  channel: LinkChannel;
  whatsapp: LinkMessage | null;
}

/**
 * Issues a one-time set-password link for a garage user (flow.md 2.1): stores the
 * token's hash and expiry on the user and records the email, inside the caller's
 * transaction (platform for admins, tenant for owners). The caller dispatches the
 * returned notification after commit. A new link replaces the previous one.
 *
 * By WhatsApp (step 7.24) the message, with the link in it, goes back to the sender, who
 * sends it from their own phone. The log says it was sent and never holds the link.
 */
@Injectable()
export class UserAccessLinksService {
  private readonly logger = new Logger(UserAccessLinksService.name);

  constructor(
    @Inject(ENV) private readonly env: Env,
    private readonly notifications: NotificationsService,
  ) {}

  async issue(
    tx: Prisma.TransactionClient,
    user: LinkUser,
    garageName: string,
    kind: 'invite' | 'reset',
    sendBy?: LinkChannel,
  ): Promise<IssuedLink> {
    const channel = sendBy ?? (user.email ? 'EMAIL' : 'WHATSAPP');
    const recipient = channel === 'EMAIL' ? user.email : user.phone;
    if (!recipient) {
      throw new AppException(
        HttpStatus.CONFLICT,
        ERROR_CODES.LINK_CONTACT_MISSING,
        channel === 'EMAIL' ? 'This person has no email' : 'This person has no phone number',
      );
    }
    const link = newAccessLink(this.env.APP_URL_GARAGE, kind);
    await tx.user.update({
      where: { id: user.id },
      data: { inviteTokenHash: link.tokenHash, inviteExpiresAt: link.expiresAt },
    });
    const locale = user.locale === 'ar' ? ('ar' as const) : ('en' as const);
    const common = {
      garageId: user.garageId,
      userId: user.id,
      channel,
      type: 'INVITE' as const,
      template: kind === 'invite' ? 'staff-invite' : 'password-reset',
      locale,
      recipient,
      // One row per issued link: a resend is a new intent, a retried request is not.
      dedupeKey: `${kind === 'invite' ? 'INVITE' : 'PASSWORD_RESET'}:${user.id}:${Date.now()}`,
      refType: 'user',
      refId: user.id,
    };
    if (channel === 'WHATSAPP') {
      const notification = await tx.notification.create({
        data: { ...common, payload: { kind }, status: 'SENT', sentAt: new Date() },
      });
      const text = whatsappLinkText(kind, { name: user.name, garageName, link: link.url }, locale);
      return { notification, channel, whatsapp: { phone: recipient.replace(/\D/g, ''), text } };
    }
    const { notification } = await this.notifications.record(tx, {
      ...common,
      payload:
        kind === 'invite'
          ? { name: user.name, garageName, link: link.url }
          : { name: user.name, link: link.url, hours: RESET_LINK_HOURS },
    });
    return { notification, channel, whatsapp: null };
  }

  /**
   * Queues the email after commit. The user and link are already saved, so a Redis
   * failure here must not turn the request into an error (the admin or owner would
   * retry and hit EMAIL_ALREADY_USED). The row stays QUEUED; a resend issues a new link,
   * and Phase 4's retry job re-queues old QUEUED rows.
   */
  async dispatch(notification: Notification): Promise<void> {
    try {
      await this.notifications.dispatch(notification);
    } catch (error) {
      this.logger.error(
        `Could not queue notification ${notification.id}; it stays QUEUED`,
        error as Error,
      );
    }
  }
}
