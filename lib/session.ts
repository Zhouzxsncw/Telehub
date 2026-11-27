import { cookies } from "next/headers";

export type Session = {
  name: string;
  initials: string;
  role: "admin" | "operator";
};

const SESSION_COOKIE = "telehub_session";

function initialsOf(name: string) {
  const trimmed = name.trim();
  if (!trimmed) return "TH";
  const parts = trimmed.split(/\s+/);
  if (parts.length > 1) {
    return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
  }
  return trimmed.slice(0, 2).toUpperCase();
}

export async function getSession(): Promise<Session | null> {
  const store = await cookies();
  const name = store.get(SESSION_COOKIE)?.value;
  if (!name) return null;
  return { name, initials: initialsOf(name), role: "admin" };
}

export const sessionCookie = SESSION_COOKIE;
