import { cookies } from "next/headers";
import type { Role } from "@/lib/contract/types";

export type Session = {
  name: string;
  initials: string;
  role: Role;
  token?: string;
};

const SESSION_COOKIE = "telehub_session";
const ROLE_COOKIE = "telehub_role";
const TOKEN_COOKIE = "telehub_token";

function initialsOf(name: string) {
  const trimmed = name.trim();
  if (!trimmed) return "TH";
  const parts = trimmed.split(/\s+/);
  if (parts.length > 1) {
    return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
  }
  return trimmed.slice(0, 2).toUpperCase();
}

function parseRole(raw: string | undefined): Role {
  if (raw === "admin" || raw === "developer" || raw === "operator" || raw === "viewer") {
    return raw;
  }
  return "operator";
}

export async function getSession(): Promise<Session | null> {
  const store = await cookies();
  const name = store.get(SESSION_COOKIE)?.value;
  if (!name) return null;
  const role = parseRole(store.get(ROLE_COOKIE)?.value);
  const token = store.get(TOKEN_COOKIE)?.value;
  return { name, initials: initialsOf(name), role, token };
}

export const sessionCookie = SESSION_COOKIE;
export const roleCookie = ROLE_COOKIE;
export const tokenCookie = TOKEN_COOKIE;
