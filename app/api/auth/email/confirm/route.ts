import { NextResponse, type NextRequest } from "next/server";
import { db, type Row } from "@/lib/db";
import { SESSION_COOKIE, SESSION_DAYS, cookieOptions, signSession } from "@/lib/session";
import { signInWithEmailLink } from "@/lib/users";

// Finishes an email sign-in. This is a POST from the confirm page, so mail scanners
// that open links in advance can't use up the link.
export async function POST(req: NextRequest) {
  const form = await req.formData();
  const token = String(form.get("token") ?? "");
  const fail = (e: string) => NextResponse.redirect(new URL(`/login?e=${e}`, req.url), 303);

  const sql = await db();
  const link = ((await sql`
    UPDATE login_links SET used_at = now()
    WHERE token = ${token} AND used_at IS NULL AND expires_at > now()
    RETURNING email, invite_token`) as Row[])[0];
  if (!link) return fail("linkexpired");

  const result = await signInWithEmailLink({
    email: String(link.email),
    inviteToken: (link.invite_token as string | null) ?? undefined,
  });
  if ("error" in result) return fail(result.error);

  const res = NextResponse.redirect(new URL("/", req.url), 303);
  res.cookies.set(SESSION_COOKIE, await signSession(result.id), cookieOptions(SESSION_DAYS * 86_400));
  return res;
}
