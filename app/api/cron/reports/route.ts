import { NextResponse, type NextRequest } from "next/server";
import { emailEnabled } from "@/lib/email";
import { dueToday, sendScheduledReports } from "@/lib/reports";
import { syncAppStore } from "@/lib/appstore";

export const maxDuration = 60;

// Called hourly-at-9-AM-Pacific by /etc/cron.d/alltails-insights on the VPS, with CRON_SECRET as a bearer token.
export async function GET(req: NextRequest) {
  if (!process.env.CRON_SECRET || req.headers.get("authorization") !== `Bearer ${process.env.CRON_SECRET}`) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  // Pull any new App Store report files first, so pages and emails never wait on Apple.
  const appStore = await syncAppStore(true).catch((e: Error) => `failed: ${e.message}`);
  if (!emailEnabled()) return NextResponse.json({ appStore, skipped: "Email isn’t set up yet (RESEND_API_KEY missing)." });
  return NextResponse.json({ appStore, results: await sendScheduledReports(dueToday()) });
}
