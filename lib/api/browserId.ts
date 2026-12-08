/** Stable across pages on the same origin, including plain HTTP on the LAN. */
export function browserId(): string {
  const key = "telehub.clientId";
  const existing = window.localStorage.getItem(key);
  if (existing) return existing;
  const bytes = crypto.getRandomValues(new Uint8Array(12));
  const id = "browser-" + Array.from(bytes, b => b.toString(16).padStart(2, "0")).join("");
  window.localStorage.setItem(key, id);
  return id;
}
