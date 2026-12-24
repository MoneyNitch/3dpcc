import type { ReactNode } from "react";

type IconName = "basket" | "box" | "chevronDown" | "clock" | "moon" | "palette" | "pencil" | "printer" | "scale" | "sun" | "invoice" | "quote" | "orders" | "calendar" | "users" | "accessories" | "chart" | "settings" | "code" | "account" | "logout";

const icons: Record<IconName, ReactNode> = {
  basket: <path d="m6 10 4-7m8 7-4-7M2 10h20l-3 11H5L2 10Zm8 4v3m4-3v3" />,
  box: <>
    <path d="m12 3 9 5-9 5-9-5 9-5Z" />
    <path d="M3 8v8l9 5 9-5V8" />
    <path d="M12 13v8" />
  </>,
  chevronDown: <path d="m6 9 6 6 6-6" />,
  clock: <>
    <circle cx="12" cy="12" r="9" />
    <path d="M12 7v5l3 2" />
  </>,
  moon: <path d="M20.9 13A9 9 0 0 1 11 3.1 9 9 0 1 0 20.9 13Z" />,
  palette: <>
    <path d="M12 3a9 9 0 0 0 0 18h1.2a2 2 0 0 0 1.4-3.4 1.8 1.8 0 0 1 1.3-3.1H18a3 3 0 0 0 3-3c0-4.7-4-8.5-9-8.5Z" />
    <path d="M7.5 10h.01M10 7.5h.01M14 7.5h.01" />
  </>,
  pencil: <>
    <path d="m15 5 4 4" />
    <path d="m4 20 4.5-1 10-10a2.1 2.1 0 0 0-3-3l-10 10L4 20Z" />
  </>,
  printer: <>
    <path d="M6 9V3h12v6" />
    <path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2" />
    <path d="M6 14h12v7H6z" />
    <path d="M18 12h.01" />
  </>,
  scale: <>
    <path d="M12 3v18M5 6h14M5 21h14" />
    <path d="m5 6-3 6h6L5 6Zm14 0-3 6h6l-3-6Z" />
  </>,
  sun: <>
    <circle cx="12" cy="12" r="4" />
    <path d="M12 2v2m0 16v2M4.93 4.93l1.42 1.42m11.3 11.3 1.42 1.42M2 12h2m16 0h2M4.93 19.07l1.42-1.42m11.3-11.3 1.42-1.42" />
  </>,
  invoice: <><path d="M6 3h12v18l-3-2-3 2-3-2-3 2V3Z" /><path d="M9 8h6M9 12h6" /></>,
  quote: <><path d="M5 3h10l4 4v14H5z" /><path d="M15 3v5h4M8 12h8M8 16h6" /></>,
  orders: <><path d="M4 5h16v15H4zM4 9h16M8 3v4m8-4v4" /><path d="m8 15 2 2 5-5" /></>,
  calendar: <><rect x="3" y="5" width="18" height="16" rx="2" /><path d="M7 3v4m10-4v4M3 10h18m-13 4h2m4 0h2m-8 3h2" /></>,
  users: <><circle cx="9" cy="8" r="3" /><path d="M3 20v-2a6 6 0 0 1 12 0v2M16 5a3 3 0 0 1 0 6m2 3a5 5 0 0 1 3 5v1" /></>,
  accessories: <><path d="M4 7h16v13H4zM3 4h18v3H3zM9 11h6" /></>,
  chart: <><path d="M4 20h16M7 17v-5m5 5V6m5 11V9" /></>,
  settings: <><circle cx="12" cy="12" r="3" /><path d="M19 12a7 7 0 0 0-.1-1l2-1.5-2-3.4-2.3.8a7 7 0 0 0-1.7-1L14.5 3h-5l-.4 2.9a7 7 0 0 0-1.7 1l-2.3-.8-2 3.4L5 11a7 7 0 0 0 0 2l-1.9 1.5 2 3.4 2.3-.8a7 7 0 0 0 1.7 1l.4 2.9h5l.4-2.9a7 7 0 0 0 1.7-1l2.3.8 2-3.4-2-1.5a7 7 0 0 0 .1-1Z" /></>,
  code: <><path d="m8 7-5 5 5 5m8-10 5 5-5 5m-2-13-4 16" /></>,
  account: <><circle cx="12" cy="8" r="3" /><path d="M5 20v-1a7 7 0 0 1 14 0v1" /></>,
  logout: <><path d="M10 4H5v16h5M14 8l4 4-4 4M8 12h10" /></>,
};

export function AppIcon({ name, size = 18, className }: {
  name: IconName;
  size?: number;
  className?: string;
}) {
  return (
    <svg
      aria-hidden="true"
      className={className}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      focusable="false"
    >
      {icons[name]}
    </svg>
  );
}
