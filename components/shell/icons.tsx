export function ModuleIcon({ id }: { id: string }) {
  switch (id) {
    case "sandbox":
      return (
        <svg viewBox="0 0 24 24">
          <path d="M12 3l8 4.5v9L12 21l-8-4.5v-9z" />
          <path d="M12 12l8-4.5M12 12v9M12 12L4 7.5" />
          <circle cx="12" cy="7.5" r="1.2" />
        </svg>
      );
    case "workspace":
    case "teleop":
      return (
        <svg viewBox="0 0 24 24">
          <path d="M7 8h10a4 4 0 014 4v1a4 4 0 01-4 4H7a4 4 0 01-4-4v-1a4 4 0 014-4z" />
          <path d="M8 11v3M6.5 12.5h3" />
          <circle cx="16" cy="12" r=".9" />
          <circle cx="18" cy="14" r=".9" />
        </svg>
      );
    case "tasks":
      return (
        <svg viewBox="0 0 24 24">
          <rect x="3" y="4" width="18" height="16" rx="2" />
          <path d="M7 9l3 3-3 3M13 15h4" />
        </svg>
      );
    case "stations":
    case "devices":
      return (
        <svg viewBox="0 0 24 24">
          <rect x="3" y="4" width="18" height="7" rx="2" />
          <rect x="3" y="13" width="18" height="7" rx="2" />
          <path d="M7 7.5h.01M7 16.5h.01" />
        </svg>
      );
    case "collect":
      return (
        <svg viewBox="0 0 24 24">
          <ellipse cx="12" cy="6" rx="7" ry="2.5" />
          <path d="M5 6v11c0 1.4 3.1 2.5 7 2.5 1.2 0 2.4-.1 3.4-.4" />
          <path d="M19 13v6M16 16l3 3 3-3" />
        </svg>
      );
    case "assets":
      return (
        <svg viewBox="0 0 24 24">
          <path d="M12 3l8 4.5v9L12 21l-8-4.5v-9z" />
          <path d="M12 12l8-4.5M12 12v9M12 12L4 7.5" />
        </svg>
      );
    case "eval":
      return (
        <svg viewBox="0 0 24 24">
          <circle cx="12" cy="12" r="9" />
          <path d="M8 12l3 3 5-6" />
        </svg>
      );
    case "guide":
      return (
        <svg viewBox="0 0 24 24">
          <path d="M4 5.5A2.5 2.5 0 016.5 3H20v17H6.5A2.5 2.5 0 004 22z" />
          <path d="M4 5.5V20M8 7h8M8 11h8M8 15h5" />
        </svg>
      );
    case "settings":
      return (
        <svg viewBox="0 0 24 24">
          <circle cx="12" cy="12" r="3" />
          <path d="M12 3v3M12 18v3M3 12h3M18 12h3M5.6 5.6l2.1 2.1M16.3 16.3l2.1 2.1M18.4 5.6l-2.1 2.1M7.7 16.3l-2.1 2.1" />
        </svg>
      );
    default:
      return null;
  }
}

export function SearchIcon() {
  return (
    <svg viewBox="0 0 24 24">
      <circle cx="11" cy="11" r="7" />
      <path d="M20 20l-3.5-3.5" />
    </svg>
  );
}

export function ExpandIcon() {
  return (
    <svg viewBox="0 0 24 24">
      <path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" />
    </svg>
  );
}

export function LogoutIcon() {
  return (
    <svg viewBox="0 0 24 24">
      <path d="M15 4h3a2 2 0 012 2v12a2 2 0 01-2 2h-3" />
      <path d="M10 17l-5-5 5-5" />
      <path d="M5 12h11" />
    </svg>
  );
}
