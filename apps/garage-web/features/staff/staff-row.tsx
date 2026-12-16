'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import {
  type BranchItem,
  type LinkChannel,
  type LinkMessage,
  type StaffItem,
  type StaffLinkResponse,
  type UpdateStaffInput,
  updateStaffSchema,
} from '@gearva/contracts';
import { Button, Field, Input, Pill } from '@gearva/ui';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useFormatter, useTranslations } from 'next-intl';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import type { z } from 'zod';
import { ApiErrorAlert } from '@/components/api-error';
import { apiPatch, apiPost } from '@/lib/api';
import { RoleAndBranchFields, branchIdValue } from './staff-fields';

export const STAFF_LIST_KEY = ['staff', 'list'] as const;

/** Their link by WhatsApp first: most staff have only a phone. */
const CHANNELS: readonly LinkChannel[] = ['WHATSAPP', 'EMAIL'];

type Action =
  | { kind: 'update'; body: UpdateStaffInput; done: string }
  | { kind: 'invite' | 'password-reset'; sendBy: LinkChannel; done: string };

/** One staff member: details, and the owner's actions on them (flow.md 1, 2.1). */
export function StaffRow({
  member,
  branches,
  onNotice,
  onLink,
}: {
  member: StaffItem;
  branches: BranchItem[];
  onNotice: (notice: string | null) => void;
  /** the message to send on WhatsApp, with the link in it (step 7.24) */
  onLink: (message: LinkMessage) => void;
}) {
  const t = useTranslations('staff');
  const tRoles = useTranslations('roles');
  const tCommon = useTranslations('common');
  const format = useFormatter();
  const queryClient = useQueryClient();
  const [editing, setEditing] = useState(false);

  const action = useMutation({
    mutationFn: async (a: Action): Promise<LinkMessage | null> => {
      if (a.kind === 'update') {
        await apiPatch<StaffItem>(`/v1/users/${member.id}`, a.body);
        return null;
      }
      const sent = await apiPost<StaffLinkResponse>(`/v1/users/${member.id}/${a.kind}`, {
        sendBy: a.sendBy,
      });
      return sent.whatsapp;
    },
    onMutate: () => onNotice(null),
    onSuccess: (message, { done }) => {
      void queryClient.invalidateQueries({ queryKey: STAFF_LIST_KEY });
      setEditing(false);
      if (message) onLink(message);
      else onNotice(done);
    },
  });

  const branch = branches.find((b) => b.id === member.branchId);
  const isOwner = member.role === 'OWNER';

  return (
    <li className="space-y-3 rounded-xl border border-line bg-card p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-medium">{member.name}</span>
            <Pill>{tRoles(member.role)}</Pill>
            {!member.isActive ? (
              <Pill tone="bad">{t('inactive')}</Pill>
            ) : (
              !member.hasPassword && <Pill tone="brand">{t('invitePending')}</Pill>
            )}
          </div>
          <p className="text-sm text-muted" dir="ltr">
            {[member.phone, member.email].filter(Boolean).join(' · ')}
          </p>
          <p className="text-sm text-muted">
            {branch ? `${branch.name} (${branch.code})` : t('allBranches')}
            {' · '}
            {member.lastLoginAt
              ? t('lastLogin', {
                  date: format.dateTime(new Date(member.lastLoginAt), {
                    dateStyle: 'medium',
                    timeStyle: 'short',
                  }),
                })
              : t('neverSignedIn')}
          </p>
          {isOwner && <p className="text-xs text-muted">{t('ownerNote')}</p>}
        </div>

        {!isOwner && !editing && (
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="secondary" onClick={() => setEditing(true)}>
              {t('edit')}
            </Button>
            {member.isActive &&
              CHANNELS.filter((c) => (c === 'EMAIL' ? member.email : member.phone)).map((c) => (
                <Button
                  key={c}
                  type="button"
                  variant="secondary"
                  disabled={action.isPending}
                  onClick={() =>
                    action.mutate({
                      kind: member.hasPassword ? 'password-reset' : 'invite',
                      sendBy: c,
                      done: t(member.hasPassword ? 'resetSent' : 'inviteSent', {
                        email: member.email ?? '',
                      }),
                    })
                  }
                >
                  {t(`${member.hasPassword ? 'reset' : 'invite'}By.${c}`)}
                </Button>
              ))}
            {member.isActive ? (
              <Button
                type="button"
                variant="danger"
                disabled={action.isPending}
                onClick={() => {
                  if (!window.confirm(t('confirmDeactivate', { name: member.name }))) return;
                  action.mutate({
                    kind: 'update',
                    body: { isActive: false },
                    done: t('deactivated', { name: member.name }),
                  });
                }}
              >
                {t('deactivate')}
              </Button>
            ) : (
              <Button
                type="button"
                variant="secondary"
                disabled={action.isPending}
                onClick={() =>
                  action.mutate({
                    kind: 'update',
                    body: { isActive: true },
                    done: t('activated', { name: member.name }),
                  })
                }
              >
                {t('activate')}
              </Button>
            )}
          </div>
        )}
      </div>

      {editing && (
        <EditStaffForm
          member={member}
          // Active branches, plus the current one so the select shows it even if inactive.
          branches={branches.filter((b) => b.isActive || b.id === member.branchId)}
          pending={action.isPending}
          onCancel={() => {
            action.reset();
            setEditing(false);
          }}
          onSubmit={(body) => action.mutate({ kind: 'update', body, done: t('saved') })}
          submitLabel={tCommon('save')}
          cancelLabel={tCommon('cancel')}
        />
      )}
      <ApiErrorAlert error={action.error} />
    </li>
  );
}

function EditStaffForm({
  member,
  branches,
  pending,
  onSubmit,
  onCancel,
  submitLabel,
  cancelLabel,
}: {
  member: StaffItem;
  branches: BranchItem[];
  pending: boolean;
  onSubmit: (body: UpdateStaffInput) => void;
  onCancel: () => void;
  submitLabel: string;
  cancelLabel: string;
}) {
  const t = useTranslations('staff');
  const form = useForm<z.input<typeof updateStaffSchema>, unknown, UpdateStaffInput>({
    resolver: zodResolver(updateStaffSchema),
    defaultValues: {
      name: member.name,
      phone: member.phone ?? '',
      email: member.email ?? '',
      role: member.role === 'OWNER' ? undefined : member.role,
      branchId: member.branchId,
    },
  });
  const { errors } = form.formState;

  return (
    <form
      className="space-y-4 border-t border-line pt-4"
      noValidate
      onSubmit={form.handleSubmit(({ name, phone, email, role, branchId }) =>
        // The branch is sent only when it changed, so an unchanged inactive branch is kept.
        onSubmit({
          name,
          phone,
          email,
          role,
          ...(branchId === member.branchId ? {} : { branchId }),
        }),
      )}
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={t('name')} error={errors.name && t('invalid.name')}>
          <Input aria-invalid={!!errors.name} {...form.register('name')} />
        </Field>
        <Field label={t('phone')} error={errors.phone && t('invalid.phone')}>
          <Input
            type="tel"
            inputMode="tel"
            dir="ltr"
            aria-invalid={!!errors.phone}
            {...form.register('phone')}
          />
        </Field>
        <Field label={t('email')} error={errors.email && t('invalid.email')}>
          <Input type="email" dir="ltr" aria-invalid={!!errors.email} {...form.register('email')} />
        </Field>
        <RoleAndBranchFields
          branches={branches}
          role={form.register('role')}
          branch={form.register('branchId', { setValueAs: branchIdValue })}
          branchError={!!errors.branchId}
        />
      </div>
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={pending}>
          {submitLabel}
        </Button>
        <Button type="button" variant="secondary" onClick={onCancel}>
          {cancelLabel}
        </Button>
      </div>
    </form>
  );
}
