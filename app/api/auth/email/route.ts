import { NextResponse, type NextRequest } from "next/server";
import { db, type Row } from "@/lib/db";
import { APP_URL, emailEnabled, emailLayout, esc, sendEmail } from "@/lib/email";
import { randomToken } from "@/lib/session";
import { mayRequestLink } from "@/lib/users";

const LINK_MINUTES = 30;

// Emails a one-time sign-in link, for people who can't use Google sign-in
// (for example a shared team address or a Google Group). The answer is the same
// whether or not the address has access, so it can't be used to find out who is a member.
export async function POST(req: NextRequest) {
  const form = await req.formData();
  const email = String(form.get("email") ?? "").trim().toLowerCase();
  const invite = String(form.get("invite") ?? "");
  const back = (q: string) =>
    NextResponse.redirect(new URL(invite ? `/invite/${encodeURIComponent(invite)}?${q}` : `/login?${q}`, req.url), 303);

  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return back("e=linkemail");
  if (!emailEnabled()) return back("e=noemail");

  const sql = await db();
  // At most one link a minute per address.
  const recent = (await sql`SELECT 1 FROM login_links WHERE email = ${email} AND created_at > now() - interval '1 minute'`) as Row[];
  if (!recent.length && (await mayRequestLink(email))) {
    const token = randomToken();
    await sql`
      INSERT INTO login_links (token, email, invite_token, expires_at)
      VALUES (${token}, ${email}, ${invite || null}, now() + make_interval(mins => ${LINK_MINUTES}))`;
    const html = emailLayout(
      "Your sign-in link for AllTails Care Insights",
      `<p style="margin:0;font-size:14px">Use the button below to sign in to the AllTails Care dashboard as <b>${esc(email)}</b>.</p>
       <p style="margin:10px 0 0;font-size:13px;color:#5a716c">The link works once and expires in ${LINK_MINUTES} minutes. If you didn’t ask for it, you can ignore this email.</p>`,
      { href: `${APP_URL}/login/link/${token}`, label: "Sign in" },
    );
    const sent = await sendEmail(email, "Your sign-in link for AllTails Care Insights", html);
    if (!sent.ok) return back("e=linkfailed");
  }
  return back(`sent=${encodeURIComponent(email)}`);
}
