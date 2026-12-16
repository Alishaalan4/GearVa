import { redirect } from '@/i18n/navigation';

/** The list is the start page since step 7.30; old links and bookmarks still work. */
export default async function CustomersPage({ params }: { params: Promise<{ locale: string }> }) {
  redirect({ href: '/', locale: (await params).locale });
}
