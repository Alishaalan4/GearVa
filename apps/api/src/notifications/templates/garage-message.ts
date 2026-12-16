import { z } from 'zod';
import type { EmailTemplate } from './index';

/**
 * Step 7.26 (flow.md 9.7): a message staff wrote, as an email. The words are theirs, so
 * only the subject and how to answer are added: replies to the email reach nobody.
 */
export const garageMessageSchema = z.object({
  garageName: z.string().min(1),
  garagePhone: z.string(),
  text: z.string().min(1),
});

export const garageMessage: EmailTemplate<z.infer<typeof garageMessageSchema>> = {
  schema: garageMessageSchema,
  render: (d) => ({
    en: {
      subject: `A message from ${d.garageName}`,
      text: `${d.text}\n\nTo answer, contact ${d.garageName}${d.garagePhone ? `: ${d.garagePhone}` : ''}.`,
    },
    ar: {
      subject: `رسالة من ${d.garageName}`,
      text: `${d.text}\n\nللرد، تواصل مع ${d.garageName}${d.garagePhone ? `: ‎${d.garagePhone}‎` : ''}.`,
    },
  }),
};
