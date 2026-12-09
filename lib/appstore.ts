import crypto from "node:crypto";
import { gunzipSync } from "node:zlib";
import { db } from "./db";

// App Store Connect Analytics Reports API.
// Apple publishes the reports as gzipped TSV files: one-off history snapshots plus a new file every day.
// We import each file once into Postgres (appstore_daily), so pages only ever read from the database.

const API = "https://api.appstoreconnect.apple.com";

// The three "Standard" reports the store funnel needs, and the daily totals taken from each.
// A report owns its metrics: re-importing a day replaces exactly these rows.
const REPORTS = {
  "App Store Discovery and Engagement Standard": ["impressions", "impressions_unique", "page_views", "page_views_unique"],
  "App Downloads Standard": ["first_downloads", "redownloads"],
  "App Store Installation and Deletion Standard": ["installs", "deletions"],
} as const;
type ReportName = keyof typeof REPORTS;

export type StoreMetric = (typeof REPORTS)[ReportName][number];

export const SOURCE_LABEL: Record<string, string> = {
  "App Store search": "App Store search",
  "App Store browse": "App Store browse",
  "Web referrer": "Websites",
  "App referrer": "Other apps",
  Unavailable: "Unknown",
};

export const appStoreConfigured = () =>
  Boolean(process.env.ASC_ISSUER_ID && process.env.ASC_KEY_ID && process.env.ASC_PRIVATE_KEY && process.env.ASC_APP_ID);

/* ---------- API client ---------- */

let jwt: { value: string; expires: number } | null = null;

function token(): string {
  if (jwt && jwt.expires > Date.now() + 60_000) return jwt.value;
  const key = (process.env.ASC_PRIVATE_KEY ?? "").replace(/\\n/g, "\n");
  const now = Math.floor(Date.now() / 1000);
  const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const unsigned =
    b64({ alg: "ES256", kid: process.env.ASC_KEY_ID, typ: "JWT" }) +
    "." +
    b64({ iss: process.env.ASC_ISSUER_ID, iat: now, exp: now + 1100, aud: "appstoreconnect-v1" });
  const sig = crypto.sign("sha256", Buffer.from(unsigned), { key, dsaEncoding: "ieee-p1363" }).toString("base64url");
  jwt = { value: `${unsigned}.${sig}`, expires: (now + 1100) * 1000 };
  return jwt.value;
}

type Resource = { id: string; attributes: Record<string, string> };
type Page = { data: Resource[]; links?: { next?: string } };

async function get(pathOrUrl: string): Promise<Page> {
  const res = await fetch(pathOrUrl.startsWith("http") ? pathOrUrl : API + pathOrUrl, {
    headers: { authorization: `Bearer ${token()}` },
    cache: "no-store",
  });
  const json = await res.json();
  if (!res.ok) throw new Error(`App Store Connect returned ${res.status}: ${json.errors?.[0]?.detail ?? "unknown error"}`);
  return json;
}

async function all(path: string): Promise<Resource[]> {
  const out: Resource[] = [];
  for (let next: string | undefined = path; next; ) {
    const page: Page = await get(next);
    out.push(...page.data);
    next = page.links?.next;
  }
  return out;
}

/* ---------- Parsing ---------- */

type Agg = Map<string, number>; // "day|metric|source" -> value

function add(agg: Agg, day: string, metric: StoreMetric, source: string, n: number) {
  if (!n) return;
  const k = `${day}|${metric}|${SOURCE_LABEL[source] ?? (source || "Unknown")}`;
  agg.set(k, (agg.get(k) ?? 0) + n);
}

function parseInto(agg: Agg, report: ReportName, tsv: string) {
  const [head, ...lines] = tsv.split("\n");
  const H = head.replace(/\r$/, "").split("\t");
  const col = (name: string) => H.indexOf(name);
  const [date, source, counts] = [col("Date"), col("Source Type"), col("Counts")];
  const event = col("Event"), type = col("Download Type"), unique = col("Unique Counts");
  for (const line of lines) {
    if (!line) continue;
    const v = line.replace(/\r$/, "").split("\t");
    const day = v[date], src = v[source], n = Number(v[counts]) || 0;
    if (report === "App Store Discovery and Engagement Standard") {
      const u = Number(v[unique]) || 0;
      if (v[event] === "Impression") (add(agg, day, "impressions", src, n), add(agg, day, "impressions_unique", src, u));
      if (v[event] === "Page view") (add(agg, day, "page_views", src, n), add(agg, day, "page_views_unique", src, u));
    } else if (report === "App Downloads Standard") {
      if (v[type] === "First-time download") add(agg, day, "first_downloads", src, n);
      if (v[type] === "Redownload") add(agg, day, "redownloads", src, n);
    } else {
      if (v[event] === "Install") add(agg, day, "installs", src, n);
      if (v[event] === "Delete") add(agg, day, "deletions", src, n);
    }
  }
}

/* ---------- Import ---------- */

async function importInstance(report: ReportName, instance: Resource) {
  const segments = await all(`/v1/analyticsReportInstances/${instance.id}/segments`);
  const agg: Agg = new Map();
  for (const s of segments) {
    const res = await fetch(s.attributes.url, { cache: "no-store" });
    if (!res.ok) throw new Error(`Couldn’t download an App Store report file (${res.status}).`);
    parseInto(agg, report, gunzipSync(Buffer.from(await res.arrayBuffer())).toString("utf8"));
  }
  const rows = [...agg].map(([k, value]) => [...k.split("|"), value] as [string, string, string, number]);
  const days = [...new Set(rows.map((r) => r[0]))];
  const metrics = [...REPORTS[report]];
  const sql = await db();
  // Daily files overlap by a day, so each file replaces the days it contains for its own metrics.
  await sql.transaction([
    sql`DELETE FROM appstore_daily WHERE day = ANY(${days}::date[]) AND metric = ANY(${metrics}::text[])`,
    sql`INSERT INTO appstore_daily (day, metric, source, value)
        SELECT * FROM unnest(${rows.map((r) => r[0])}::date[], ${rows.map((r) => r[1])}::text[], ${rows.map((r) => r[2])}::text[], ${rows.map((r) => r[3])}::int[])
        ON CONFLICT (day, metric, source) DO UPDATE SET value = EXCLUDED.value`,
    sql`INSERT INTO appstore_imports (instance_id, report, processing_date) VALUES (${instance.id}, ${report}, ${instance.attributes.processingDate})
        ON CONFLICT (instance_id) DO NOTHING`,
  ]);
}

async function runSync() {
  const sql = await db();
  const done = new Set(((await sql`SELECT instance_id FROM appstore_imports`) as { instance_id: string }[]).map((r) => r.instance_id));
  const requests = await all(`/v1/apps/${process.env.ASC_APP_ID}/analyticsReportRequests`);
  const todo: { report: ReportName; instance: Resource }[] = [];
  for (const req of requests) {
    for (const category of ["APP_STORE_ENGAGEMENT", "COMMERCE", "APP_USAGE"]) {
      const reports = await all(`/v1/analyticsReportRequests/${req.id}/reports?filter[category]=${category}&limit=200`);
      for (const r of reports) {
        const name = r.attributes.name as ReportName;
        if (!(name in REPORTS)) continue;
        const instances = await all(`/v1/analyticsReports/${r.id}/instances?filter[granularity]=DAILY&limit=200`);
        for (const i of instances) if (!done.has(i.id)) todo.push({ report: name, instance: i });
      }
    }
  }
  // Oldest file first (the history snapshot, then each daily file), so the newest numbers for a day win.
  todo.sort((a, b) => a.instance.attributes.processingDate.localeCompare(b.instance.attributes.processingDate));
  for (const t of todo) await importInstance(t.report, t.instance);
  return todo.length;
}

// Checks Apple for new files at most once an hour. The claim lives in the database, so separate
// route bundles and server processes never import at the same time. `force` (the hourly cron) only
// skips a check made in the last few minutes.
async function claim(force: boolean): Promise<boolean> {
  const sql = await db();
  const gap = force ? "5 minutes" : "1 hour";
  const r = await sql`INSERT INTO appstore_sync (id, checked_at) VALUES (1, now())
    ON CONFLICT (id) DO UPDATE SET checked_at = now() WHERE appstore_sync.checked_at < now() - ${gap}::interval
    RETURNING id`;
  return (r as unknown[]).length > 0;
}

let running: Promise<number> | null = null;

export async function syncAppStore(force = false): Promise<number> {
  if (!appStoreConfigured()) return 0;
  running ??= (async () => {
    if (!(await claim(force))) return 0;
    try {
      return await runSync();
    } catch (e) {
      // Let the next page load try again in about 10 minutes instead of an hour.
      const sql = await db();
      await sql`UPDATE appstore_sync SET checked_at = now() - interval '50 minutes' WHERE id = 1`;
      throw e;
    }
  })().finally(() => (running = null));
  return running;
}

/* ---------- Reading ---------- */

export type StoreRow = { day: string; metric: StoreMetric; source: string; value: number };

// Last day that has download data (Apple's files arrive a day or two late).
// Apple's reports arrive separately, so a day can have downloads but no impressions yet.
// The latest day is the most recent one that the engagement and downloads reports both cover.
export async function latestStoreDay(): Promise<string | null> {
  const sql = await db();
  const r = (await sql`SELECT min(d)::text AS d FROM (
      SELECT max(day) AS d FROM appstore_daily WHERE metric IN ('impressions', 'page_views', 'first_downloads') GROUP BY metric
    ) m HAVING count(*) = 3`) as { d: string | null }[];
  return r[0]?.d ?? null;
}

export async function storeRows(from: string, to: string): Promise<StoreRow[]> {
  const sql = await db();
  const rows = (await sql`SELECT day::text AS day, metric, source, value FROM appstore_daily WHERE day BETWEEN ${from}::date AND ${to}::date`) as StoreRow[];
  return rows.map((r) => ({ ...r, value: Number(r.value) }));
}
