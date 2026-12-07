'use client';

import React, { forwardRef, useState } from 'react';
import { Eye, EyeOff } from 'lucide-react';

export interface PasswordInputProps
  extends Omit<React.InputHTMLAttributes<HTMLInputElement>, 'type'> {
  leftIcon?: React.ReactNode;
  wrapperClassName?: string;
  iconSize?: 'sm' | 'md';
  toggleLabel?: string;
}

/**
 * Reusable password / secret input with a built-in visibility eye toggle.
 * Use this component anywhere a password, PIN, API token, or secret is entered.
 */
const PasswordInput = forwardRef<HTMLInputElement, PasswordInputProps>(function PasswordInput(
  {
    className = '',
    wrapperClassName = '',
    leftIcon,
    iconSize = 'md',
    toggleLabel = 'password',
    ...props
  },
  ref
) {
  const [visible, setVisible] = useState(false);
  const iconCls = iconSize === 'sm' ? 'h-3.5 w-3.5' : 'h-4 w-4';
  const paddingCls = `${leftIcon ? 'pl-9' : ''} ${iconSize === 'sm' ? 'pr-9' : 'pr-10'}`.trim();

  return (
    <div className={`relative ${wrapperClassName}`.trim()}>
      {leftIcon ? (
        <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-zinc-500">
          {leftIcon}
        </span>
      ) : null}
      <input
        ref={ref}
        type={visible ? 'text' : 'password'}
        className={`${className} ${paddingCls}`.trim()}
        {...props}
      />
      <button
        type="button"
        onClick={() => setVisible(v => !v)}
        aria-label={visible ? `Hide ${toggleLabel}` : `Show ${toggleLabel}`}
        aria-pressed={visible}
        title={visible ? `Hide ${toggleLabel}` : `Show ${toggleLabel}`}
        className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded-md p-0.5 text-zinc-400 transition hover:text-zinc-200 cursor-pointer"
      >
        {visible ? <EyeOff className={iconCls} /> : <Eye className={iconCls} />}
      </button>
    </div>
  );
});

export default PasswordInput;
