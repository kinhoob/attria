import React from "react";

interface PulsoLogoProps {
  size?: number;
}

/**
 * Marca da Attria: squircle verde-pinheiro com o traço de batimento em menta.
 * (Substitui o mascote "Pulsinho" da Attria original como marca principal.)
 */
export const PulsoLogo: React.FC<PulsoLogoProps> = ({ size = 22 }) => (
  <svg
    className="attria-mark"
    width={size}
    height={size}
    viewBox="0 0 64 64"
    role="img"
    aria-label="Attria"
  >
    <rect width="64" height="64" rx="18" fill="#0d2b26" />
    <path
      d="M12 34H22L27.5 18L35 46L41 28L45 34H52"
      stroke="#7fe0bc"
      strokeWidth="4.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      fill="none"
    />
    <circle cx="52" cy="34" r="3.5" fill="#7fe0bc" />
  </svg>
);
