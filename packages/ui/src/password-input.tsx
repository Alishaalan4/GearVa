'use client';

import { type ComponentProps, useState } from 'react';
import { Input } from './index';

/**
 * A password box with an eye button that shows or hides what was typed. The labels come
 * from the app (this package has no translations).
 */
export function PasswordInput({
  showLabel,
  hideLabel,
  className = '',
  ...props
}: Omit<ComponentProps<'input'>, 'type'> & { showLabel: string; hideLabel: string }) {
  const [visible, setVisible] = useState(false);
  return (
    <span className="relative block">
      <Input type={visible ? 'text' : 'password'} className={`pe-11 ${className}`} {...props} />
      <button
        type="button"
        className="absolute inset-y-0 end-0 flex w-11 items-center justify-center rounded-e-[10px] text-muted hover:text-ink focus:outline-none focus-visible:ring-1 focus-visible:ring-brand"
        aria-label={visible ? hideLabel : showLabel}
        aria-pressed={visible}
        title={visible ? hideLabel : showLabel}
        onClick={() => setVisible((v) => !v)}
      >
        <svg
          width="20"
          height="20"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z" />
          <circle cx="12" cy="12" r="3" />
          {visible && <path d="M3 3l18 18" />}
        </svg>
      </button>
    </span>
  );
}
