'use client';

import { type AdminTotpVerifyInput, parseSecondFactor } from '@gearva/contracts';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { ApiErrorAlert } from '@/components/api-error';
import { Button, Field, Input } from '@gearva/ui';

/**
 * One box for the 6-digit code or, once 2FA is on, a recovery code: the form sees from the
 * text which of the two it is (step 7.31; two boxes before, and the second never sent).
 */
export function SecondFactorForm({
  codeLabel,
  submitLabel,
  allowRecovery,
  pending,
  error,
  onSubmit,
}: {
  codeLabel: string;
  submitLabel: string;
  allowRecovery: boolean;
  pending: boolean;
  error: unknown;
  onSubmit: (values: AdminTotpVerifyInput) => void;
}) {
  const t = useTranslations('verify');
  const [text, setText] = useState('');
  const [invalid, setInvalid] = useState(false);
  const invalidText = allowRecovery ? t('codeOrRecoveryInvalid') : t('codeInvalid');

  return (
    <form
      className="space-y-4"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        const values = parseSecondFactor(text);
        const ok = values !== null && (allowRecovery || values.code !== undefined);
        setInvalid(!ok);
        if (ok) onSubmit(values);
      }}
    >
      <Field label={codeLabel} error={invalid ? invalidText : undefined}>
        <Input
          inputMode={allowRecovery ? 'text' : 'numeric'}
          autoComplete="one-time-code"
          autoCapitalize="none"
          spellCheck={false}
          dir="ltr"
          className="font-mono text-lg tracking-widest"
          aria-invalid={invalid}
          value={text}
          onChange={(event) => {
            setText(event.target.value);
            setInvalid(false);
          }}
        />
      </Field>
      {allowRecovery && <p className="text-sm text-muted">{t('recoveryHint')}</p>}
      <ApiErrorAlert error={error} />
      <Button type="submit" className="w-full" disabled={pending}>
        {submitLabel}
      </Button>
    </form>
  );
}
