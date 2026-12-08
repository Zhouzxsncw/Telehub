import { NextResponse } from "next/server";
import { roleCookie, sessionCookie, tokenCookie } from "@/lib/session";

export async function GET(req: Request) {
  const res = NextResponse.redirect(new URL("/login", req.url), { status: 303 });
  res.cookies.delete(sessionCookie);
  res.cookies.delete(roleCookie);
  res.cookies.delete(tokenCookie);
  return res;
}
