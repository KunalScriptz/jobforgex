import { isChristmas } from "@/lib/christmas";

/** Santa hat on the top-right corner of a card. The card must be `relative`. Gone after Christmas. */
export function SantaHat() {
  if (!isChristmas()) return null;
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 32 28"
      className="pointer-events-none absolute -right-[7px] -top-[7px] h-6 w-7 -scale-x-100 drop-shadow-sm"
    >
      <path d="M5.5 21 C6 11 13 3.5 21.5 4 C26 4.3 28.6 8 28.4 13 C26.5 10.8 24.6 10.2 22.6 10.8 C23.6 13 23.9 15 23.8 17 Z" fill="#dc2626" />
      <path d="M12 18.5 C13 12.5 16.5 8.5 22.6 10.8 C23.6 13 23.9 15 23.8 17 Z" fill="#b91c1c" />
      <rect x="2.5" y="17.2" width="24" height="6.6" rx="3.3" transform="rotate(-10 14.5 20.5)" fill="#ffffff" stroke="#cbd5e1" strokeWidth="0.8" />
      <circle cx="28" cy="14.6" r="3.2" fill="#ffffff" stroke="#cbd5e1" strokeWidth="0.8" />
    </svg>
  );
}
