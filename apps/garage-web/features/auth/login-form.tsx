'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import { type StaffLoginInput, type StaffProfile, signInIdentifierSchema } from '@gearva/contracts';
import { Button, Field, Input } from '@gearva/ui';
import { PasswordInput } from '@gearva/ui/password-input';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { useForm } from 'react-hook-form';
import { z } from 'zod';
import { ApiErrorAlert } from '@/components/api-error';
import { Link, useRouter } from '@/i18n/navigation';
import { apiPost, lockReasonOf } from '@/lib/api';
import { AuthLayout } from './auth-layout';
import { STAFF_QUERY_KEY } from './use-staff';

const formSchema = z.object({
  identifier: signInIdentifierSchema,
  password: z.string().min(1).max(200),
});

/** flow.md 2.2: phone or email + password. A locked garage gets the lock screen (Providers). */
export function LoginForm() {
  const t = useTranslations('login');
  const tp = useTranslations('password');
  const router = useRouter();
  const queryClient = useQueryClient();
  const form = useForm<{ identifier: string; password: string }, unknown, StaffLoginInput>({
    resolver: zodResolver(formSchema),
    defaultValues: { identifier: '', password: '' },
  });
  const login = useMutation({
    mutationFn: (values: StaffLoginInput) => apiPost<StaffProfile>('/v1/auth/login', values),
    onSuccess: (profile) => {
      queryClient.setQueryData(STAFF_QUERY_KEY, profile);
      router.replace('/');
    },
  });
  const { errors } = form.formState;

  return (
    <AuthLayout title={t('title')}>
      <p className="-mt-3 mb-5 text-sm text-muted">{t('subtitle')}</p>
      <form
        className="space-y-4"
        noValidate
        onSubmit={form.handleSubmit((values) => login.mutate(values))}
      >
        <Field label={t('identifier')} error={errors.identifier && t('identifierInvalid')}>
          <Input
            autoComplete="username"
            dir="ltr"
            aria-invalid={!!errors.identifier}
            {...form.register('identifier')}
          />
        </Field>
        <Field label={t('password')} error={errors.password && t('passwordRequired')}>
          <PasswordInput
            showLabel={tp('show')}
            hideLabel={tp('hide')}
            autoComplete="current-password"
            aria-invalid={!!errors.password}
            {...form.register('password')}
          />
        </Field>
        {!lockReasonOf(login.error) && <ApiErrorAlert error={login.error} />}
        <Button type="submit" className="w-full" disabled={login.isPending}>
          {t('submit')}
        </Button>
        <p className="text-center text-xs text-muted">{t('forgot')}</p>
        <p className="text-center text-sm">
          {t('newGarage')}{' '}
          <Link href="/welcome#apply" className="font-semibold text-brand-ink underline">
            {t('apply')}
          </Link>
        </p>
      </form>
    </AuthLayout>
  );
}
