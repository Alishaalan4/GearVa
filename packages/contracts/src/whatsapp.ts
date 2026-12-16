import { z } from 'zod';

// Step 7.10 (flow.md 9.7): "Message on WhatsApp". Staff pick a ready message, may change
// it, and send it from their own WhatsApp; Gearva only writes the text and logs the click.
// The templates are fixed for every garage (user decision 2026-11-27).

export const WHATSAPP_TEMPLATES = [
  /** the visit is done: the car can be picked up (visit page) */
  'CAR_READY',
  /** the invoice of the visit, its total and what is left to pay (visit page) */
  'INVOICE_READY',
  /** what the customer still owes this garage (when they owe something) */
  'PAYMENT_DUE',
  /** a general "time for your car's service" */
  'SERVICE_DUE',
  /** thank you for the visit */
  'THANK_YOU',
  /** a greeting only; staff write the rest */
  'FREE',
] as const;
export type WhatsappTemplate = (typeof WHATSAPP_TEMPLATES)[number];

/** GET /v1/customers/:customerId/messages: the visit gives the car and invoice templates. */
export const customerMessagesQuerySchema = z.object({ visitId: z.uuid().optional() });
export type CustomerMessagesQuery = z.infer<typeof customerMessagesQuerySchema>;

/** Where a message to a customer can go (step 7.26). */
export interface MessageTo {
  /** digits only, for https://wa.me/<phone>; null without a phone */
  phone: string | null;
  /** they use the owner app: it shows in their inbox, with a push */
  app: boolean;
  email: string | null;
}

export interface CustomerMessages {
  to: MessageTo;
  /** the customer's language: the texts are written in it */
  locale: 'en' | 'ar';
  /** the templates that fit, in the order of WHATSAPP_TEMPLATES, each with its text */
  messages: { template: WhatsappTemplate; text: string }[];
}

/** What Gearva sends itself; WhatsApp is sent by staff and only logged. */
export const MESSAGE_CHANNELS = ['APP', 'EMAIL'] as const;
export type MessageChannel = (typeof MESSAGE_CHANNELS)[number];

const messageText = z.string().trim().min(1).max(1000);
const sendBy = z.array(z.enum(MESSAGE_CHANNELS)).min(1).max(MESSAGE_CHANNELS.length);

/** POST /v1/customers/:customerId/messages: the text as staff left it. */
export const sendMessageSchema = z.object({
  template: z.enum(WHATSAPP_TEMPLATES),
  visitId: z.uuid().optional(),
  text: messageText,
  sendBy,
});
export type SendMessageInput = z.infer<typeof sendMessageSchema>;

/** POST /v1/reminders/:reminderId/message: `round` when it is on the "To send" list. */
export const sendReminderMessageSchema = z.object({
  text: messageText,
  sendBy,
  round: z.number().int().positive().optional(),
});
export type SendReminderMessageInput = z.infer<typeof sendReminderMessageSchema>;

export interface SentMessage {
  /** the customer or the reminder (the audit row's entity) */
  id: string;
  /** one log row for each channel */
  notificationIds: string[];
}

/** POST /v1/customers/:customerId/whatsapp-sent: staff opened WhatsApp with a message. */
export const whatsappSentSchema = z.object({
  template: z.enum(WHATSAPP_TEMPLATES),
  visitId: z.uuid().optional(),
});
export type WhatsappSentInput = z.infer<typeof whatsappSentSchema>;

export interface WhatsappSentResponse {
  /** the customer (also the audit row's entity) */
  id: string;
  /** the WhatsApp row in the notification log */
  notificationId: string;
}
