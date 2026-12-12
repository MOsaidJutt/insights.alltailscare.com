import { db, type Row } from "@/lib/db";
import { ROLE_HELP, ROLE_LABEL, type Role } from "@/lib/users";

const ERRORS: Record<string, string> = {
  linkemail: "Enter a valid email address.",
  noemail: "Email sign-in isn’t available right now. Use Google sign-in or ask an admin.",
  linkfailed: "We couldn’t send the email just now. Try again in a minute.",
};

export default async function Invite({
  params,
  searchParams,
}: {
  params: Promise<{ token: string }>;
  searchParams: Promise<{ e?: string; sent?: string }>;
}) {
  const { token } = await params;
  const { e, sent } = await searchParams;
  const sql = await db();
  const invite = ((await sql`SELECT email, role, created_by, expires_at, accepted_at FROM invites WHERE token = ${token}`) as Row[])[0];
  const valid = invite && !invite.accepted_at && new Date(invite.expires_at as string) > new Date();

  return (
    <main className="login">
      <div className="card login-card">
        <h1>AllTails Care Insights</h1>
        {valid ? (
          <>
            <p>
              <b>{String(invite.created_by)}</b> invited <b>{String(invite.email)}</b> to view the AllTails Care dashboard as{" "}
              <b>{ROLE_LABEL[invite.role as Role]}</b>.
            </p>
            <p className="muted">{ROLE_HELP[invite.role as Role]}</p>
            <a className="google-btn" href={`/api/auth/google?invite=${encodeURIComponent(token)}`}>
              Accept and sign in with Google
            </a>
            <p className="note">Use the Google account for {String(invite.email)}.</p>
            {e && ERRORS[e] && <p className="err">{ERRORS[e]}</p>}
            {sent ? (
              <p className="ok-msg">
                Sign-in link sent to <b>{String(invite.email)}</b>. Check that inbox (and spam). The link works for 30 minutes.
              </p>
            ) : (
              <form action="/api/auth/email" method="post" className="link-form">
                <input type="hidden" name="email" value={String(invite.email)} />
                <input type="hidden" name="invite" value={token} />
                <button type="submit" className="link-btn">
                  No Google account? Email a sign-in link to {String(invite.email)}
                </button>
              </form>
            )}
          </>
        ) : (
          <p className="err">
            {invite ? "This invite has expired or was already used." : "This invite link isn’t valid."} Ask an admin for a new one.
          </p>
        )}
      </div>
    </main>
  );
}
