'use client';

import React from 'react';

type IconProps = React.SVGProps<SVGSVGElement>;

/** SF Symbols–inspired rounded Apple iOS/macOS icon set */

export function SFBag({ className = 'h-4 w-4', ...props }: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true" {...props}>
      <path
        d="M8.25 8.5V7a3.75 3.75 0 1 1 7.5 0v1.5"
        stroke="currentColor"
        strokeWidth="1.75"
        strokeLinecap="round"
      />
      <rect
        x="4.5"
        y="8.5"
        width="15"
        height="12"
        rx="3.5"
        fill="currentColor"
        fillOpacity="0.14"
        stroke="currentColor"
        strokeWidth="1.75"
      />
    </svg>
  );
}

export function SFSun({ className = 'h-4 w-4', ...props }: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true" {...props}>
      <circle cx="12" cy="12" r="4.25" fill="currentColor" />
      <path
        d="M12 2.75v2M12 19.25v2M4.75 12h-2M21.25 12h-2M6.87 6.87 5.46 5.46M18.54 18.54l-1.41-1.41M17.13 6.87l1.41-1.41M5.46 18.54l1.41-1.41"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
      />
    </svg>
  );
}

export function SFMoon({ className = 'h-4 w-4', ...props }: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true" {...props}>
      <path
        d="M19.4 14.7A7.6 7.6 0 0 1 9.3 4.6a7.7 7.7 0 1 0 10.1 10.1Z"
        fill="currentColor"
      />
    </svg>
  );
}

export function SFSliders({ className = 'h-4 w-4', ...props }: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true" {...props}>
      <path
        d="M4 7.5h16M4 16.5h16"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinecap="round"
      />
      <circle cx="9" cy="7.5" r="2.25" fill="currentColor" />
      <circle cx="15" cy="16.5" r="2.25" fill="currentColor" />
    </svg>
  );
}

export function SFPerson({ className = 'h-4 w-4', ...props }: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true" {...props}>
      <circle cx="12" cy="8.25" r="3.5" fill="currentColor" />
      <path
        d="M5.25 19.25c.75-3.3 3.4-5.25 6.75-5.25s6 1.95 6.75 5.25"
        stroke="currentColor"
        strokeWidth="1.85"
        strokeLinecap="round"
      />
    </svg>
  );
}

export function SFKey({ className = 'h-4 w-4', ...props }: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true" {...props}>
      <circle
        cx="8.5"
        cy="12"
        r="3.75"
        fill="currentColor"
        fillOpacity="0.16"
        stroke="currentColor"
        strokeWidth="1.75"
      />
      <path
        d="M12.25 12h8M17.25 12v2.5M20 12v2"
        stroke="currentColor"
        strokeWidth="1.75"
        strokeLinecap="round"
      />
    </svg>
  );
}

export function SFServer({ className = 'h-4 w-4', ...props }: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true" {...props}>
      <rect
        x="3.5"
        y="4.5"
        width="17"
        height="6"
        rx="2.2"
        fill="currentColor"
        fillOpacity="0.14"
        stroke="currentColor"
        strokeWidth="1.65"
      />
      <rect
        x="3.5"
        y="13.5"
        width="17"
        height="6"
        rx="2.2"
        fill="currentColor"
        fillOpacity="0.14"
        stroke="currentColor"
        strokeWidth="1.65"
      />
      <circle cx="7.2" cy="7.5" r="1" fill="currentColor" />
      <circle cx="7.2" cy="16.5" r="1" fill="currentColor" />
    </svg>
  );
}

export function SFPin({ className = 'h-4 w-4', ...props }: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true" {...props}>
      <path
        d="M12 21s6.25-5.3 6.25-10.75a6.25 6.25 0 1 0-12.5 0C5.75 15.7 12 21 12 21Z"
        fill="currentColor"
        fillOpacity="0.16"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinejoin="round"
      />
      <circle cx="12" cy="10.25" r="2" fill="currentColor" />
    </svg>
  );
}

export function SFMail({ className = 'h-4 w-4', ...props }: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true" {...props}>
      <rect
        x="3.25"
        y="5.5"
        width="17.5"
        height="13"
        rx="3"
        fill="currentColor"
        fillOpacity="0.14"
        stroke="currentColor"
        strokeWidth="1.65"
      />
      <path
        d="m5 7.5 6.1 4.45a1.5 1.5 0 0 0 1.8 0L19 7.5"
        stroke="currentColor"
        strokeWidth="1.65"
        strokeLinecap="round"
      />
    </svg>
  );
}

export function SFArrowRight({ className = 'h-4 w-4', ...props }: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true" {...props}>
      <path
        d="M5 12h13.5M13.25 6.75 18.5 12l-5.25 5.25"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function SFSend({ className = 'h-4 w-4', ...props }: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true" {...props}>
      <path
        d="M20.3 4.4 4 10.6c-.8.3-.75 1.45.05 1.7l5.8 1.85 1.85 5.8c.25.8 1.4.85 1.7.05L19.6 3.7c.25-.65.95.05.7.7Z"
        fill="currentColor"
        fillOpacity="0.18"
        stroke="currentColor"
        strokeWidth="1.65"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function SFCheckCircle({ className = 'h-4 w-4', ...props }: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true" {...props}>
      <circle cx="12" cy="12" r="9.25" fill="currentColor" fillOpacity="0.16" stroke="currentColor" strokeWidth="1.7" />
      <path
        d="m8.5 12.25 2.4 2.4 4.8-5.1"
        stroke="currentColor"
        strokeWidth="1.9"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function SFMenu({ className = 'h-4 w-4', ...props }: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true" {...props}>
      <path d="M4.5 8h15M4.5 16h15" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
    </svg>
  );
}

export function SFClose({ className = 'h-4 w-4', ...props }: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true" {...props}>
      <path d="M6.5 6.5 17.5 17.5M17.5 6.5l-11 11" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
    </svg>
  );
}
