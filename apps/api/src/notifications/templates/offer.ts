import { DISCOUNT_TYPES, centsToDecimal, localDate } from '@gearva/contracts';
import type { Garage, Offer } from '@gearva/database';
import { z } from 'zod';
import type { Locale } from '../notification-channel';
import type { EmailTemplate } from './index';
import { day } from './reminders';

/**
 * Step 7.27 (flow.md 10): an offer sent to customers. The title and text are the garage's,
 * in the language it wrote them; the rest is in the customer's.
 */
export const offerSchema = z.object({
  garageName: z.string().min(1),
  garagePhone: z.string(),
  title: z.string().min(1),
  body: z.string(),
  discountType: z.enum(DISCOUNT_TYPES),
  discountValue: z.number().int(),
  /** YYYY-MM-DD, the last day; null = no end */
  endsOn: z.iso.date().nullable(),
});
type OfferData = z.infer<typeof offerSchema>;

/** What the messages about this offer say. */
export function offerPayload(
  offer: Pick<Offer, 'title' | 'body' | 'discountType' | 'discountValue' | 'expiresAt'>,
  garage: Pick<Garage, 'name' | 'phone' | 'timezone'>,
): OfferData {
  return {
    garageName: garage.name,
    garagePhone: garage.phone,
    title: offer.title,
    body: offer.body,
    discountType: offer.discountType,
    discountValue: offer.discountValue,
    endsOn: offer.expiresAt ? localDate(offer.expiresAt, garage.timezone) : null,
  };
}

function discount(d: OfferData, locale: Locale): string {
  const value =
    d.discountType === 'PERCENT' ? `${d.discountValue}%` : `$${centsToDecimal(d.discountValue)}`;
  return locale === 'en' ? `${value} off` : `خصم ${value}`;
}

/** "15% off at Haddad Auto, until 31 December 2026." */
export function offerLine(d: OfferData, locale: Locale): string {
  const until = d.endsOn === null ? '' : day(d.endsOn, locale);
  return locale === 'en'
    ? `${discount(d, locale)} at ${d.garageName}${until && `, until ${until}`}.`
    : `${discount(d, locale)} لدى ${d.garageName}${until && `، حتى ${until}`}.`;
}

export const offerEmail: EmailTemplate<OfferData> = {
  schema: offerSchema,
  render: (d) => ({
    en: {
      subject: `${d.garageName}: ${d.title}`,
      text: [
        d.title,
        offerLine(d, 'en'),
        d.body,
        `To use it, visit ${d.garageName}${d.garagePhone ? ` or call ${d.garagePhone}` : ''}.`,
        `You get this as a customer of ${d.garageName}. To stop its offers, tell the garage, or turn them off in the Gearva app.`,
      ]
        .filter(Boolean)
        .join('\n\n'),
    },
    ar: {
      subject: `${d.garageName}: ${d.title}`,
      text: [
        d.title,
        offerLine(d, 'ar'),
        d.body,
        `للاستفادة منه، زر ${d.garageName}${d.garagePhone ? ` أو اتصل على ‎${d.garagePhone}‎` : ''}.`,
        `تصلك هذه الرسالة لأنك زبون لدى ${d.garageName}. لإيقاف عروضه، أخبر الكراج أو أوقفها من تطبيق Gearva.`,
      ]
        .filter(Boolean)
        .join('\n\n'),
    },
  }),
};
