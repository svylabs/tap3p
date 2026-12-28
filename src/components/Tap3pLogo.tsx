import React from 'react';

interface Tap3pLogoProps {
  size?: number;
  showWordmark?: boolean;
  className?: string;
}

export const Tap3pLogo: React.FC<Tap3pLogoProps> = ({
  size = 32,
  showWordmark = true,
  className = '',
}) => {
  return (
    <span className={`inline-flex items-center gap-2.5 ${className}`}>
      <svg
        width={size}
        height={size}
        viewBox="0 0 64 64"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        aria-hidden="true"
        className="shrink-0"
      >
        <defs>
          <linearGradient
            id="tap3p-p1"
            x1="12"
            y1="26"
            x2="34"
            y2="52"
            gradientUnits="userSpaceOnUse"
          >
            <stop offset="0%" stopColor="#818CF8" />
            <stop offset="100%" stopColor="#4F46E5" />
          </linearGradient>
          <linearGradient
            id="tap3p-p2"
            x1="52"
            y1="26"
            x2="30"
            y2="52"
            gradientUnits="userSpaceOnUse"
          >
            <stop offset="0%" stopColor="#34D399" />
            <stop offset="100%" stopColor="#059669" />
          </linearGradient>
        </defs>

        <rect x="2" y="2" width="60" height="60" rx="16" fill="#11131C" />
        <rect
          x="2.75"
          y="2.75"
          width="58.5"
          height="58.5"
          rx="15.25"
          stroke="#262A38"
          strokeWidth="1.5"
        />

        {/* Third-party capital rings supporting from below */}
        <circle
          cx="23.5"
          cy="38.5"
          r="11.5"
          stroke="url(#tap3p-p1)"
          strokeWidth="4.2"
        />
        <circle
          cx="40.5"
          cy="38.5"
          r="11.5"
          stroke="url(#tap3p-p2)"
          strokeWidth="4.2"
        />

        {/* Borrower loan ring supported on top */}
        <circle
          cx="32"
          cy="23.5"
          r="11.5"
          fill="#11131C"
          fillOpacity="0.65"
          stroke="#F4F4F5"
          strokeWidth="4.2"
        />
      </svg>

      {showWordmark && (
        <span className="text-base font-semibold tracking-tight text-white">
          tap3p
        </span>
      )}
    </span>
  );
};
