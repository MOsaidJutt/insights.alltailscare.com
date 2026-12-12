import { db, type Row } from "@/lib/db";

// Landing page for an emailed sign-in link. Signing in takes a button press,
// so link checkers in mail systems can't use the link up before the person does.
export default async function EmailLink({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const sql = await db();
  const link = ((await sql`SELECT email, used_at, expires_at FROM login_links WHERE token = ${token}`) as Row[])[0];
  const valid = link && !link.used_at && new Date(link.expires_at as string) > new Date();

  return (
    <main className="login">
      <div className="card login-card">
        <h1>AllTails Care Insights</h1>
        {valid ? (
          <>
            <p>
              Sign in as <b>{String(link.email)}</b>
            </p>
            <form action="/api/auth/email/confirm" method="post" className="link-form">
              <input type="hidden" name="token" value={token} />
              <button type="submit">Sign in</button>
            </form>
          </>
        ) : (
          <>
            <p className="err">This sign-in link has expired or was already used.</p>
            <a className="google-btn" href="/login">
              Get a new link
            </a>
          </>
        )}
      </div>
    </main>
  );
}
