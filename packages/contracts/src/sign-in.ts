import { z } from 'zod';
import { normalizePhone } from './phone';

/**
 * The phone or the email a person signs in with: car owners since step 7.23, garage staff
 * since 7.24. The email in lower case, or the phone in E.164 ("03 123 456" and
 * "+961 3 123456" are the same).
 */
export const signInIdentifierSchema = z
  .string()
  .trim()
  .min(1)
  .max(254)
  .transform((value, ctx) => {
    const found = value.includes('@')
      ? z.email().safeParse(value.toLowerCase()).data
      : normalizePhone(value);
    if (!found) {
      ctx.addIssue({ code: 'custom', message: 'Enter a valid phone number or email' });
      return z.NEVER;
    }
    return found;
  });

/** Apps and pages from before send `email`; it is read as the identifier. */
export const acceptEmail = (body: unknown) => {
  if (typeof body !== 'object' || body === null || 'identifier' in body) return body;
  const { email: identifier, ...rest } = body as Record<string, unknown>;
  return identifier === undefined ? body : { ...rest, identifier };
};

// One-time links sent by the garage owner or by Gearva (flow.md 2.1, step 7.24).

/** By email, or by the sender from their own WhatsApp. */
export const LINK_CHANNELS = ['EMAIL', 'WHATSAPP'] as const;
export type LinkChannel = (typeof LINK_CHANNELS)[number];

/** Left out: by email when the person has one, else WhatsApp. */
export const sendLinkSchema = z.object({ sendBy: z.enum(LINK_CHANNELS).optional() }).default({});
export type SendLinkInput = z.infer<typeof sendLinkSchema>;

/**
 * The message to send, with the link in it. Returned once, to the sender; only the link's
 * hash is stored. Null when the link went by email.
 */
export interface LinkMessage {
  /** digits only, for wa.me */
  phone: string;
  text: string;
}
