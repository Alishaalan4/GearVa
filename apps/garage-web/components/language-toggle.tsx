'use client';

import { useLocale, useTranslations } from 'next-intl';
import { usePathname, useRouter } from '@/i18n/navigation';
import { LOCALE_COOKIE } from '@/i18n/routing';

const ONE_YEAR_SECONDS = 365 * 24 * 60 * 60;

/** Switches between English and Arabic on the same page and remembers the choice. */
export function LanguageToggle({
  className = 'text-sm text-soft-ink hover:text-ink',
}: {
  className?: string;
}) {
  const t = useTranslations('nav');
  const locale = useLocale();
  const pathname = usePathname();
  const router = useRouter();
  return (
    <button
      type="button"
      className={className}
      onClick={() => {
        const next = locale === 'ar' ? 'en' : 'ar';
        // Read by proxy.ts, so links without /en or /ar (emails, bookmarks) open in it.
        document.cookie = `${LOCALE_COOKIE}=${next}; path=/; max-age=${ONE_YEAR_SECONDS}; samesite=lax`;
        // Keep ?type=, ?token= and the like: without them the page loses what it was opened for.
        router.replace(`${pathname}${window.location.search}`, { locale: next });
      }}
    >
      {t('switchLanguage')}
    </button>
  );
}
