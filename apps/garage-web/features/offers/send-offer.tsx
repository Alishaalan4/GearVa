'use client';

import type { MessageChannel, OfferAudience, OfferItem, OfferSent } from '@gearva/contracts';
import { Alert, Button, Field, Select } from '@gearva/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { ApiErrorAlert } from '@/components/api-error';
import { api, apiPost } from '@/lib/api';
import { type BranchOption, BranchOptions } from './branch-options';

const WAYS: { way: MessageChannel; reach: 'app' | 'email' }[] = [
  { way: 'APP', reach: 'app' },
  { way: 'EMAIL', reach: 'email' },
];

/**
 * Step 7.27 (flow.md 10): send an offer to the customers, in the app, by email or both.
 * Says how many it reaches before the press, because a sent message cannot be taken back.
 * `branches`: the choice of people of all branches for an offer of the whole garage.
 */
export function SendOffer({
  offer,
  branches,
  onClose,
}: {
  offer: OfferItem;
  branches: BranchOption[];
  onClose: () => void;
}) {
  const t = useTranslations('offers.send');
  const tOffers = useTranslations('offers');
  const tCommon = useTranslations('common');
  const queryClient = useQueryClient();
  const [branchId, setBranchId] = useState('');
  const [off, setOff] = useState<MessageChannel[]>([]);
  const audienceKey = ['offer-audience', offer.id, branchId];
  const audience = useQuery({
    queryKey: audienceKey,
    queryFn: () =>
      api<OfferAudience>(
        `/v1/offers/${offer.id}/audience${branchId ? `?branchId=${branchId}` : ''}`,
      ),
    // Never a count from before: customers were added, or it was sent.
    gcTime: 0,
  });
  const send = useMutation({
    mutationFn: (sendBy: MessageChannel[]) =>
      apiPost<OfferSent>(`/v1/offers/${offer.id}/send`, {
        sendBy,
        ...(branchId ? { branchId } : {}),
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['offers'] });
      void queryClient.invalidateQueries({ queryKey: ['notifications'] });
      void queryClient.invalidateQueries({ queryKey: audienceKey });
    },
  });
  const a = audience.data;
  const picked = a ? WAYS.filter((w) => a[w.reach].fresh > 0 && !off.includes(w.way)) : [];
  const emailsWait = a && picked.some((w) => w.way === 'EMAIL') && a.email.fresh > a.emailsPerDay;

  return (
    <div className="mt-4 space-y-3 border-t border-line pt-4">
      <h3 className="font-bold">{t('title')}</h3>
      {branches.length > 1 && (
        <Field label={t('to')}>
          <Select
            value={branchId}
            disabled={send.isPending}
            onChange={(e) => {
              setBranchId(e.target.value);
              send.reset();
            }}
          >
            <option value="">{tOffers('allBranches')}</option>
            <BranchOptions branches={branches} />
          </Select>
        </Field>
      )}
      {audience.isPending && <p className="text-sm text-muted">{tCommon('loading')}</p>}
      <ApiErrorAlert error={audience.error} />
      {a && (
        <>
          <fieldset className="space-y-2">
            <legend className="sr-only">{t('title')}</legend>
            {WAYS.map(({ way, reach }) => {
              const { total, fresh } = a[reach];
              const on = picked.some((w) => w.way === way);
              return (
                <label
                  key={way}
                  className={`flex min-h-11 items-center gap-3 rounded-[10px] border px-3 py-2 text-sm ${
                    on ? 'border-brand bg-tint' : 'border-line bg-card'
                  } ${fresh > 0 ? 'cursor-pointer' : 'cursor-not-allowed opacity-60'}`}
                >
                  <input
                    type="checkbox"
                    className="size-4 shrink-0"
                    checked={on}
                    disabled={fresh === 0 || send.isPending}
                    onChange={(e) =>
                      setOff((o) => (e.target.checked ? o.filter((w) => w !== way) : [...o, way]))
                    }
                  />
                  <span>
                    <span className="font-semibold">{t(`ways.${way}`)}</span>{' '}
                    <span className="text-muted">
                      {total === 0
                        ? t(`nobody.${way}`)
                        : fresh === 0
                          ? t('allHaveIt', { count: total })
                          : t('reach', { count: fresh })}
                    </span>
                  </span>
                </label>
              );
            })}
          </fieldset>
          <ul className="space-y-0.5 text-xs text-muted">
            {a.optedOut > 0 && <li>{t('optedOut', { count: a.optedOut })}</li>}
            {picked.length > 0 && <li>{t('when')}</li>}
            {emailsWait && <li>{t('emailsPerDay', { count: a.emailsPerDay })}</li>}
            {picked.length > 0 && <li>{t('noUndo')}</li>}
          </ul>
        </>
      )}
      {send.data && (
        <Alert tone="success">{t('done', { app: send.data.app, email: send.data.email })}</Alert>
      )}
      <ApiErrorAlert error={send.error} />
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          disabled={picked.length === 0 || send.isPending || audience.isFetching}
          onClick={() => send.mutate(picked.map((w) => w.way))}
        >
          {t('send')}
        </Button>
        <Button type="button" variant="secondary" onClick={onClose}>
          {send.data ? tCommon('close') : tCommon('cancel')}
        </Button>
      </div>
    </div>
  );
}
