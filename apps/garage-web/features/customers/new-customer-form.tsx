'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import {
  type CreateCustomerInput,
  type CreateCustomerResponse,
  createCustomerSchema,
} from '@gearva/contracts';
import { Button, Card, Field, Input, Select, Textarea } from '@gearva/ui';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { type UseFormRegisterReturn, useForm, useWatch } from 'react-hook-form';
import type { z } from 'zod';
import { ApiErrorAlert } from '@/components/api-error';
import { useStaff } from '@/features/auth/use-staff';
import { useBranches } from '@/features/branches/use-branches';
import { useRouter } from '@/i18n/navigation';
import { apiPost } from '@/lib/api';

/**
 * Step 7.17 (flow.md 1.1): which branch the customer is added to, for people of all
 * branches in a garage with more than one. Left alone, it is the main branch.
 */
function BranchField({ field }: { field: UseFormRegisterReturn }) {
  const t = useTranslations('customers');
  const branches = useBranches();
  const active = branches.data?.items.filter((b) => b.isActive) ?? [];
  if (active.length < 2) return null;
  return (
    <Field label={t('branch')} hint={t('branchHint')}>
      <Select {...field}>
        <option value="">{t('branchMain')}</option>
        {active
          .filter((b) => !b.isMain)
          .map((b) => (
            <option key={b.id} value={b.id}>
              {b.name} ({b.code})
            </option>
          ))}
      </Select>
    </Field>
  );
}

/**
 * flow.md 3.1: a name, and a phone or an email (step 7.23). A phone or email
 * this garage already has opens that customer instead of creating a duplicate (flow.md 13).
 */
export function NewCustomerForm({ phone = '' }: { phone?: string }) {
  const t = useTranslations('customers');
  const router = useRouter();
  const queryClient = useQueryClient();
  const { data: me } = useStaff();
  const form = useForm<z.input<typeof createCustomerSchema>, unknown, CreateCustomerInput>({
    resolver: zodResolver(createCustomerSchema),
    defaultValues: { name: '', phone, email: '', notes: '' },
  });
  const { errors } = form.formState;
  const [phoneTyped, emailTyped] = useWatch({ control: form.control, name: ['phone', 'email'] });

  const create = useMutation({
    mutationFn: (values: CreateCustomerInput) =>
      apiPost<CreateCustomerResponse>('/v1/customers', values),
    onSuccess: (customer) => {
      queryClient.setQueryData(['customer', customer.id], customer);
      void queryClient.invalidateQueries({ queryKey: ['customers'] });
      router.push(
        customer.created
          ? `/customers/${customer.id}`
          : { pathname: `/customers/${customer.id}`, query: { existing: '1' } },
      );
    },
  });

  return (
    <form
      className="mx-auto max-w-xl space-y-6"
      noValidate
      onSubmit={form.handleSubmit((values) => create.mutate(values))}
    >
      <h1 className="text-2xl font-extrabold">{t('newTitle')}</h1>
      <Card>
        <div className="space-y-4">
          <Field label={t('name')} error={errors.name && t('invalid.name')}>
            <Input autoFocus aria-invalid={!!errors.name} {...form.register('name')} />
          </Field>
          <Field
            label={t('phone')}
            hint={t('phoneHint')}
            error={
              errors.phone &&
              (errors.phone.type === 'custom' && !phoneTyped && !emailTyped
                ? t('invalid.contact')
                : t('invalid.phone'))
            }
          >
            <Input
              type="tel"
              inputMode="tel"
              dir="ltr"
              aria-invalid={!!errors.phone}
              {...form.register('phone')}
            />
          </Field>
          <Field
            label={t('email')}
            hint={t('emailHint')}
            error={errors.email && t('invalid.email')}
          >
            <Input
              type="email"
              inputMode="email"
              autoComplete="off"
              dir="ltr"
              aria-invalid={!!errors.email}
              {...form.register('email')}
            />
          </Field>
          {/* mechanics and receptionists always have one branch, and so do some managers */}
          {me && me.branchId === null && (
            <BranchField field={form.register('branchId', { setValueAs: (v) => v || undefined })} />
          )}
          <Field label={t('notes')} error={errors.notes && t('invalid.notes')}>
            <Textarea rows={2} {...form.register('notes')} />
          </Field>
        </div>
      </Card>
      <ApiErrorAlert error={create.error} />
      <Button type="submit" className="w-full sm:w-auto" disabled={create.isPending}>
        {t('submit')}
      </Button>
    </form>
  );
}
