import { NextResponse } from "next/server";
import { sessionCookie } from "@/lib/session";

export async function POST(req: Request) {
  const form = await req.formData();
  const username = String(form.get("username") ?? "").trim();
  const password = String(form.get("password") ?? "");

  const expectedUser = process.env.TELEHUB_USER ?? "admin";
  const expectedPass = process.env.TELEHUB_PASS ?? "telehub";

  if (!username || username !== expectedUser || password !== expectedPass) {
    return NextResponse.redirect(new URL("/login?error=1", req.url), { status: 303 });
  }

  const res = NextResponse.redirect(new URL("/m/teleop", req.url), { status: 303 });
  res.cookies.set(sessionCookie, username, {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    maxAge: 60 * 60 * 8,
  });
  return res;
}
