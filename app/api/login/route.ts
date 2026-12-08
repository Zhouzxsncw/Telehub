import { NextResponse } from "next/server";
import { roleCookie, sessionCookie, tokenCookie } from "@/lib/session";

function backendBaseUrl(): string {
  const configured = process.env.TELEHUB_A_INTERNAL_HTTP?.trim() || process.env.NEXT_PUBLIC_A_HTTP?.trim();
  if (configured) return configured.replace(/\/$/, "");
  const port = process.env.NEXT_PUBLIC_A_PORT?.trim() || "8000";
  return `http://127.0.0.1:${port}`;
}

export async function POST(req: Request) {
  const form = await req.formData();
  const username = String(form.get("username") ?? "").trim();
  const password = String(form.get("password") ?? "");

  if (!username || !password) {
    return NextResponse.redirect(new URL("/login?error=1", req.url), { status: 303 });
  }

  let token = "";
  let resolvedRole = "operator";
  let resolvedName = username;

  try {
    const resp = await fetch(`${backendBaseUrl()}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username, password }),
      signal: AbortSignal.timeout(3000),
    });
    if (resp.status === 401 || resp.status === 400) {
      return NextResponse.redirect(new URL("/login?error=1", req.url), { status: 303 });
    }
    if (!resp.ok) {
      return NextResponse.redirect(new URL("/login?error=backend", req.url), { status: 303 });
    }
    const data = (await resp.json()) as {
      token: string;
      user: { username: string; role: string };
    };
    token = data.token;
    resolvedName = data.user.username;
    resolvedRole = data.user.role;
  } catch {
    // Allow offline sandbox-only login with default demo credential if FastAPI :8000 is stopped
    const expectedUser = process.env.TELEHUB_USER ?? "admin";
    const expectedPass = process.env.TELEHUB_PASS ?? "telehub";
    if (username !== expectedUser || password !== expectedPass) {
      return NextResponse.redirect(new URL("/login?error=backend", req.url), { status: 303 });
    }
    resolvedRole = "admin";
  }

  const res = NextResponse.redirect(new URL("/m/workspace", req.url), { status: 303 });
  const cookieOpts = {
    httpOnly: false,
    sameSite: "lax" as const,
    path: "/",
    maxAge: 60 * 60 * 8,
  };
  res.cookies.set(sessionCookie, resolvedName, cookieOpts);
  res.cookies.set(roleCookie, resolvedRole, cookieOpts);
  if (token) {
    res.cookies.set(tokenCookie, token, cookieOpts);
  } else {
    res.cookies.delete(tokenCookie);
  }
  return res;
}
