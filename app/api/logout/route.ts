import { NextResponse } from "next/server";
import { sessionCookie } from "@/lib/session";

export async function GET(req: Request) {
  const res = NextResponse.redirect(new URL("/login", req.url), { status: 303 });
  res.cookies.delete(sessionCookie);
  return res;
}
