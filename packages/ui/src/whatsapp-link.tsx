'use client';

import { useState } from 'react';
import { Button, buttonClass } from './index';

/**
 * A message with a one-time link, ready to send from the sender's own WhatsApp (flow.md
 * 2.1, step 7.24). It is shown once: the link is nowhere else. The texts come from the app.
 */
export function WhatsappLink({
  message,
  texts,
  onClose,
}: {
  message: { phone: string; text: string };
  texts: { title: string; hint: string; open: string; copy: string; copied: string; close: string };
  onClose: () => void;
}) {
  const [copied, setCopied] = useState(false);
  return (
    <section className="space-y-3 rounded-xl border border-brand bg-card p-4" aria-live="polite">
      <div>
        <h3 className="font-bold">{texts.title}</h3>
        <p className="text-sm text-muted">{texts.hint}</p>
      </div>
      <p
        className="whitespace-pre-line break-words rounded-[10px] bg-soft px-3 py-2 text-sm"
        dir="auto"
      >
        {message.text}
      </p>
      <div className="flex flex-wrap gap-2">
        <a
          href={`https://wa.me/${message.phone}?text=${encodeURIComponent(message.text)}`}
          target="_blank"
          rel="noopener noreferrer"
          className={buttonClass()}
        >
          {texts.open}
        </a>
        <Button
          type="button"
          variant="secondary"
          onClick={() => {
            void navigator.clipboard.writeText(message.text).then(() => setCopied(true));
          }}
        >
          {copied ? texts.copied : texts.copy}
        </Button>
        <Button type="button" variant="secondary" onClick={onClose}>
          {texts.close}
        </Button>
      </div>
    </section>
  );
}
