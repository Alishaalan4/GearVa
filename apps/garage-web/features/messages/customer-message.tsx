'use client';

import type {
  CustomerMessages,
  SentMessage,
  StaffRole,
  WhatsappSentResponse,
  WhatsappTemplate,
} from '@gearva/contracts';
import { Button, Card, Textarea } from '@gearva/ui';
import { useQuery } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { ApiErrorAlert } from '@/components/api-error';
import { useStaff } from '@/features/auth/use-staff';
import { api, apiPost } from '@/lib/api';
import { SendBy } from './send-by';

/** Who may message customers (flow.md 9.7, as the reminder list); the API checks too. */
const MESSAGE_ROLES: readonly StaffRole[] = ['OWNER', 'MANAGER', 'RECEPTIONIST'];

/**
 * Steps 7.10 and 7.26 (flow.md 9.7): "Send a message". Pick a ready message (written in the
 * customer's language), change it if needed, and send it by WhatsApp (from the garage's own
 * phone), to the owner app, by email, or several at once.
 */
export function CustomerMessage({ customerId, visitId }: { customerId: string; visitId?: string }) {
  const t = useTranslations('whatsapp');
  const staff = useStaff();
  const [open, setOpen] = useState(false);
  if (!staff.data || !MESSAGE_ROLES.includes(staff.data.role)) return null;

  return (
    <Card>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-semibold">{t('title')}</h2>
          <p className="text-sm text-muted">{t('intro')}</p>
        </div>
        {!open && (
          <Button type="button" onClick={() => setOpen(true)}>
            {t('start')}
          </Button>
        )}
      </div>
      {open && (
        <Composer customerId={customerId} visitId={visitId} onClose={() => setOpen(false)} />
      )}
    </Card>
  );
}

function Composer({
  customerId,
  visitId,
  onClose,
}: {
  customerId: string;
  visitId?: string;
  onClose: () => void;
}) {
  const t = useTranslations('whatsapp');
  const tCommon = useTranslations('common');
  const [template, setTemplate] = useState<WhatsappTemplate | null>(null);
  const [text, setText] = useState('');

  const messages = useQuery({
    queryKey: ['customer-messages', customerId, visitId ?? null],
    queryFn: () =>
      api<CustomerMessages>(
        `/v1/customers/${customerId}/messages${visitId ? `?visitId=${visitId}` : ''}`,
      ),
    refetchOnWindowFocus: false,
  });
  if (messages.isPending) return <p className="mt-3 text-sm text-muted">{tCommon('loading')}</p>;
  if (messages.error) {
    return (
      <div className="mt-3">
        <ApiErrorAlert error={messages.error} />
      </div>
    );
  }
  const m = messages.data;
  const choose = (next: WhatsappTemplate) => {
    setTemplate(next);
    setText(m.messages.find((x) => x.template === next)?.text ?? '');
  };

  return (
    <div className="mt-4 space-y-4">
      <div className="flex flex-wrap gap-2">
        {m.messages.map((x) => (
          <button
            key={x.template}
            type="button"
            aria-pressed={template === x.template}
            onClick={() => choose(x.template)}
            className={`h-9 rounded-full border px-3 text-sm font-semibold ${
              template === x.template
                ? 'border-brand bg-brand text-on-brand'
                : 'border-line bg-card hover:border-ink'
            }`}
          >
            {t(`templates.${x.template}`)}
          </button>
        ))}
      </div>

      {template && (
        <>
          <div className="space-y-1">
            <Textarea
              rows={4}
              maxLength={1000}
              value={text}
              dir={m.locale === 'ar' ? 'rtl' : 'ltr'}
              lang={m.locale}
              aria-label={t('text')}
              onChange={(e) => setText(e.target.value)}
            />
            <p className="text-xs text-muted">{t(`written.${m.locale}`)}</p>
          </div>
          <SendBy
            key={template}
            to={m.to}
            text={text}
            onWhatsapp={() =>
              apiPost<WhatsappSentResponse>(`/v1/customers/${customerId}/whatsapp-sent`, {
                template,
                ...(visitId ? { visitId } : {}),
              })
            }
            onSend={(sendBy) =>
              apiPost<SentMessage>(`/v1/customers/${customerId}/messages`, {
                template,
                ...(visitId ? { visitId } : {}),
                text,
                sendBy,
              })
            }
            onCancel={onClose}
          />
        </>
      )}
      {!template && <p className="text-sm text-muted">{t('pick')}</p>}
    </div>
  );
}
