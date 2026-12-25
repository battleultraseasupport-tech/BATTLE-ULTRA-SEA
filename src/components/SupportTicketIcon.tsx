import React from 'react';

interface SupportTicketIconProps {
  className?: string;
}

export function SupportTicketIcon({
  className = 'h-[18px] w-auto shrink-0',
}: SupportTicketIconProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
      className={className}
    >
      <g transform="rotate(-12 12 12)">
        <path
          d="M4 5.5H20C20.83 5.5 21.5 6.17 21.5 7V9.7C20.23 9.93 19.3 10.87 19.3 12C19.3 13.13 20.23 14.07 21.5 14.3V17C21.5 17.83 20.83 18.5 20 18.5H4C3.17 18.5 2.5 17.83 2.5 17V14.3C3.77 14.07 4.7 13.13 4.7 12C4.7 10.87 3.77 9.93 2.5 9.7V7C2.5 6.17 3.17 5.5 4 5.5Z"
          fill="currentColor"
          fillOpacity="0.16"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinejoin="round"
        />
        <line
          x1="15.2"
          y1="7.5"
          x2="15.2"
          y2="16.5"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinecap="round"
          strokeDasharray="1.8 2.2"
        />
      </g>
    </svg>
  );
}
