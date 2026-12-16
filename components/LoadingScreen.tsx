import React from 'react';

interface LoadingScreenProps {
  label?: string;
  detail?: string;
  variant?: 'fullscreen' | 'inline' | 'toast';
}

export default function LoadingScreen({
  label = 'Loading...',
  detail = 'Preparing workspace',
  variant = 'fullscreen',
}: LoadingScreenProps) {
  if (variant === 'toast') {
    return (
      <div
        role="status"
        aria-live="polite"
        className="pointer-events-none fixed bottom-4 right-4 z-[9998] w-[min(calc(100vw-2rem),19rem)] sm:bottom-5 sm:right-5"
        style={{ animation: 'ishLoaderFadeIn 160ms ease-out forwards' }}
      >
        <div className="ish-loader-card flex items-center gap-3 rounded-2xl px-3.5 py-2.5 backdrop-blur-xl">
          <div className="relative flex h-9 w-9 shrink-0 items-center justify-center">
            <span
              aria-hidden="true"
              className="absolute inset-0 rounded-full bg-gradient-to-tr from-[#d4af37]/25 via-transparent to-[#2997ff]/25 blur-sm"
            />
            <svg
              aria-hidden="true"
              viewBox="0 0 64 64"
              className="ish-loader-ring absolute inset-0 h-9 w-9"
            >
              <circle
                cx="32"
                cy="32"
                r="28"
                fill="none"
                stroke="currentColor"
                strokeOpacity="0.14"
                strokeWidth="3"
              />
              <path
                d="M32 4 A28 28 0 0 1 60 32"
                fill="none"
                stroke="#d4af37"
                strokeWidth="3.5"
                strokeLinecap="round"
              />
            </svg>
            <svg aria-hidden="true" viewBox="0 0 128 128" className="relative h-5 w-5">
              <rect width="128" height="128" rx="28" fill="#121214" />
              <polygon
                points="64,18 110,64 64,110 18,64"
                fill="none"
                stroke="#d4af37"
                strokeWidth="5.5"
              />
              <text
                x="64"
                y="82"
                textAnchor="middle"
                fontFamily="Georgia, 'Times New Roman', serif"
                fontSize="54"
                fill="#d4af37"
              >
                I
              </text>
            </svg>
          </div>

          <div className="min-w-0 flex-1 text-left">
            <p className="font-display truncate text-xs font-semibold tracking-tight">{label}</p>
            {detail ? <p className="ish-loader-subtext truncate text-[11px]">{detail}</p> : null}
            <div className="ish-loader-track mt-1.5 h-1 w-full overflow-hidden rounded-full">
              <div className="ish-loader-bar h-full w-1/2 rounded-full" />
            </div>
          </div>
        </div>
      </div>
    );
  }
  const card = (
    <div className="ish-loader-card w-full max-w-xs rounded-3xl px-7 py-6 text-center">
      <div className="relative mx-auto mb-4 flex h-16 w-16 items-center justify-center">
        {/* Soft ambient halo */}
        <span
          aria-hidden="true"
          className="absolute inset-0 rounded-full bg-gradient-to-tr from-[#d4af37]/25 via-transparent to-[#2997ff]/25 blur-md"
        />
        {/* Crisp orbital spinner ring */}
        <svg
          aria-hidden="true"
          viewBox="0 0 64 64"
          className="ish-loader-ring absolute inset-0 h-16 w-16"
        >
          <circle
            cx="32"
            cy="32"
            r="28"
            fill="none"
            stroke="currentColor"
            strokeOpacity="0.12"
            strokeWidth="2.5"
          />
          <path
            d="M32 4 A28 28 0 0 1 60 32"
            fill="none"
            stroke="#d4af37"
            strokeWidth="3"
            strokeLinecap="round"
          />
        </svg>

        {/* Brand diamond crest (matches public/icon.svg) */}
        <svg
          aria-hidden="true"
          viewBox="0 0 128 128"
          className="relative h-10 w-10 drop-shadow-sm"
        >
          <rect width="128" height="128" rx="28" fill="#121214" />
          <polygon
            points="64,18 110,64 64,110 18,64"
            fill="none"
            stroke="#d4af37"
            strokeWidth="4.5"
          />
          <polygon
            points="64,30 98,64 64,98 30,64"
            fill="none"
            stroke="#d4af37"
            strokeWidth="1.8"
            opacity="0.6"
          />
          <text
            x="64"
            y="81"
            textAnchor="middle"
            fontFamily="Georgia, 'Times New Roman', serif"
            fontSize="52"
            fill="#d4af37"
          >
            I
          </text>
        </svg>
      </div>

      <p className="font-display text-sm font-semibold tracking-tight">{label}</p>
      {detail ? <p className="ish-loader-subtext mt-1 text-xs">{detail}</p> : null}

      {/* Sweeping indeterminate progress bar */}
      <div className="ish-loader-track mt-4 h-1.5 w-full overflow-hidden rounded-full">
        <div className="ish-loader-bar h-full w-1/2 rounded-full" />
      </div>
    </div>
  );

  if (variant === 'inline') {
    return (
      <div
        role="status"
        aria-live="polite"
        className="flex min-h-[240px] w-full items-center justify-center p-6"
      >
        {card}
      </div>
    );
  }

  return (
    <div
      role="status"
      aria-live="polite"
      aria-busy="true"
      className="ish-loader-backdrop fixed inset-0 z-[9999] flex items-center justify-center p-4"
    >
      {card}
    </div>
  );
}
