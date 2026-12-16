'use client';

import type { CustomerMessages, InvoiceDetail, WhatsappSentResponse } from '@gearva/contracts';
import { Alert, Button, Textarea, buttonClass } from '@gearva/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { useMemo, useState } from 'react';
import { ApiErrorAlert } from '@/components/api-error';
import { ApiError, api, apiFile, apiPost } from '@/lib/api';

/** A phone or tablet whose share menu takes files (computers get the download instead). */
function canShare(file: File): boolean {
  return (
    window.matchMedia('(pointer: coarse)').matches &&
    typeof navigator.canShare === 'function' &&
    navigator.canShare({ files: [file] })
  );
}

function download(file: File): void {
  const url = URL.createObjectURL(file);
  const a = document.createElement('a');
  a.href = url;
  a.download = file.name;
  document.body.append(a);
  a.click();
  a.remove();
  // Long enough for the browser to have read it.
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/**
 * Step 7.25 (flow.md 7.6): the invoice's PDF on WhatsApp, from the staff member's own
 * account. WhatsApp takes no file from a web page (user decision: no link to the PDF
 * either), so on a phone the share menu opens with the PDF in it, and anywhere the PDF is
 * downloaded and the customer's chat opens with the message written; staff attach it.
 *
 * The PDF is fetched when this opens, not on the tap: a browser shares only in the moment
 * of a tap, which a wait would use up.
 */
export function SendInvoice({
  invoice,
  customerId,
  hasPhone,
  onClose,
}: {
  invoice: InvoiceDetail;
  customerId: string;
  hasPhone: boolean;
  onClose: () => void;
}) {
  const t = useTranslations('invoice.send');
  const tCommon = useTranslations('common');
  const queryClient = useQueryClient();
  const [typed, setTyped] = useState<string | null>(null);

  const pdf = useQuery({
    // A payment or an edit makes a new PDF.
    queryKey: ['invoice-pdf', invoice.id, invoice.totalCents, invoice.paidCents],
    queryFn: () => apiFile(`/v1/invoices/${invoice.id}/pdf`),
    // INVOICE_PDF_NOT_READY: it is being made, the first one takes up to a minute.
    retry: (count, error) =>
      count < 20 && error instanceof ApiError && error.code === 'INVOICE_PDF_NOT_READY',
    retryDelay: 3000,
    refetchOnWindowFocus: false,
    gcTime: 0,
  });
  const file = useMemo(
    () =>
      pdf.data
        ? new File([pdf.data], `${invoice.number.replace(/[^\w-]+/g, '-')}.pdf`, {
            type: 'application/pdf',
          })
        : null,
    [pdf.data, invoice.number],
  );
  const messages = useQuery({
    queryKey: ['customer-messages', customerId, invoice.visitId],
    queryFn: () =>
      api<CustomerMessages>(`/v1/customers/${customerId}/messages?visitId=${invoice.visitId}`),
    enabled: hasPhone,
    refetchOnWindowFocus: false,
  });
  // Gearva trusts the button, as for every WhatsApp message (flow.md 9.7).
  const log = useMutation({
    mutationFn: () =>
      apiPost<WhatsappSentResponse>(`/v1/customers/${customerId}/whatsapp-sent`, {
        template: 'INVOICE_READY',
        visitId: invoice.visitId,
      }),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ['notifications'] }),
  });
  const logOnce = () => {
    if (hasPhone && !log.isSuccess && !log.isPending) log.mutate();
  };
  const share = useMutation({
    mutationFn: async (shared: File) => {
      try {
        await navigator.share({ files: [shared] });
        return true;
      } catch (error) {
        // Closing the share menu is not a failure, and nothing was sent.
        if (error instanceof DOMException && error.name === 'AbortError') return false;
        throw error;
      }
    },
    onSuccess: (done) => {
      if (done) logOnce();
    },
  });

  // The file exists only in the browser, so this never runs on the server.
  const shares = file !== null && canShare(file);

  const text =
    typed ?? messages.data?.messages.find((m) => m.template === 'INVOICE_READY')?.text ?? '';
  const url = messages.data?.to.phone
    ? `https://wa.me/${messages.data.to.phone}?text=${encodeURIComponent(text.trim())}`
    : null;
  const ready = file !== null && url !== null;

  return (
    <div className="space-y-4">
      <ApiErrorAlert error={pdf.error ?? messages.error} />
      {pdf.isPending && <p className="text-sm text-muted">{t('preparing')}</p>}

      {shares && file && (
        <div className="space-y-2">
          <Button type="button" disabled={share.isPending} onClick={() => share.mutate(file)}>
            {t('share')}
          </Button>
          <p className="text-sm text-muted">{t('shareHint')}</p>
          {share.data === true && <Alert tone="success">{t('shared')}</Alert>}
          {share.error && <Alert>{t('shareFailed')}</Alert>}
        </div>
      )}

      {hasPhone ? (
        <div className={`space-y-3 ${shares ? 'border-t border-line pt-4' : ''}`}>
          {shares && <p className="text-sm font-semibold">{t('otherWay')}</p>}
          <Textarea
            rows={3}
            value={text}
            dir={messages.data?.locale === 'ar' ? 'rtl' : 'ltr'}
            aria-label={t('message')}
            onChange={(e) => setTyped(e.target.value)}
          />
          <a
            href={url ?? undefined}
            target="_blank"
            rel="noopener noreferrer"
            aria-disabled={!ready}
            className={`${buttonClass(shares ? 'secondary' : 'primary')} ${
              ready ? '' : 'pointer-events-none opacity-50'
            }`}
            onClick={() => {
              if (file) download(file);
              logOnce();
            }}
          >
            {t('downloadOpen')}
          </a>
          <p className="text-sm text-muted">{t('attachHint')}</p>
          {log.isSuccess && !share.data && <Alert tone="success">{t('opened')}</Alert>}
          <ApiErrorAlert error={log.error} />
        </div>
      ) : (
        <div className="space-y-2">
          <p className="text-sm text-muted">{t('noPhone')}</p>
          <Button
            type="button"
            variant="secondary"
            disabled={!file}
            onClick={() => file && download(file)}
          >
            {t('download')}
          </Button>
        </div>
      )}

      <Button type="button" variant="secondary" onClick={onClose}>
        {tCommon('close')}
      </Button>
    </div>
  );
}
