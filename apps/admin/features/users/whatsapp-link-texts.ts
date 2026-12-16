import { useTranslations } from 'next-intl';

/** The texts of the WhatsApp link panel (@gearva/ui/whatsapp-link) for one person. */
export function useWhatsappLinkTexts() {
  const t = useTranslations('whatsappLink');
  return (name: string) => ({
    title: t('title', { name }),
    hint: t('hint'),
    open: t('open'),
    copy: t('copy'),
    copied: t('copied'),
    close: t('close'),
  });
}
