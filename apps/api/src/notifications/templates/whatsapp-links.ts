import type { Locale } from '../notification-channel';

/**
 * Step 7.24 (flow.md 2.1): the WhatsApp message that carries a one-time set-password link,
 * in the language of the person who gets it. The sender sends it from their own phone.
 */
export function whatsappLinkText(
  kind: 'invite' | 'reset',
  d: { name: string; garageName: string; link: string },
  locale: Locale,
): string {
  if (locale === 'en') {
    return kind === 'invite'
      ? `Hello ${d.name}, here is your access to ${d.garageName} on Gearva. Open this link and create your password (it works once, for 7 days):\n${d.link}`
      : `Hello ${d.name}, open this link to choose a new Gearva password (it works once, for 24 hours):\n${d.link}`;
  }
  return kind === 'invite'
    ? `مرحباً ${d.name}، هذا دخولك إلى ${d.garageName} على Gearva. افتح هذا الرابط وأنشئ كلمة المرور (يعمل مرة واحدة، لمدة 7 أيام):\n${d.link}`
    : `مرحباً ${d.name}، افتح هذا الرابط لاختيار كلمة مرور جديدة على Gearva (يعمل مرة واحدة، لمدة 24 ساعة):\n${d.link}`;
}
