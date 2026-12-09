import { runReport } from "./ga";
import { SIGNUP_COMPLETED } from "./events";
import { appStoreConfigured, latestStoreDay, storeRows, syncAppStore, type StoreMetric, type StoreRow } from "./appstore";
import { concreteDate, type PeriodKey } from "./periods";

// Full acquisition funnel for iPhone: App Store (impressions → page views → first-time downloads)
// joined to Google Analytics (opened the app → created an account), over the same days.

const DAYS: Record<PeriodKey, number> = { daily: 1, weekly: 7, monthly: 30 };
const DAY = 86_400_000;
const iso = (d: Date) => d.toISOString().slice(0, 10);
const shift = (day: string, n: number) => iso(new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY));

export type StoreStep = { key: string; label: string; detail: string; short: string; value: number; source: "App Store" | "Google Analytics" };
export type StoreSource = { source: string; impressions: number; uniqueImpressions: number; pageViews: number; downloads: number };
export type StoreFunnel = {
  from: string;
  to: string;
  steps: StoreStep[];
  prevSteps: StoreStep[];
  installs: number;
  redownloads: number;
  deletions: number;
  sources: StoreSource[];
  trend: { day: string; pageViews: number; downloads: number; opened: number }[];
  lagDays: number;
};

const total = (rows: StoreRow[], metric: StoreMetric, from: string, to: string) =>
  rows.filter((r) => r.metric === metric && r.day >= from && r.day <= to).reduce((a, r) => a + r.value, 0);

const iosOnly = { filter: { fieldName: "platform", stringFilter: { matchType: "EXACT", value: "iOS" } } };
const events = (values: string[]) => ({ filter: { fieldName: "eventName", inListFilter: { values } } });

// New iPhone users (first session inside the range) who opened the app and who created an account.
async function gaSteps(from: string, to: string) {
  const r = await runReport({
    dateRanges: [{ startDate: from, endDate: to }],
    dimensions: [{ name: "eventName" }, { name: "firstSessionDate" }],
    metrics: [{ name: "totalUsers" }],
    dimensionFilter: { andGroup: { expressions: [iosOnly, events(["first_open", ...SIGNUP_COMPLETED])] } },
    limit: 5000,
  });
  const [f, t] = [from.replace(/-/g, ""), to.replace(/-/g, "")];
  const rows = r.rows.filter((x) => x.d[1] >= f && x.d[1] <= t);
  const sum = (names: string[]) => rows.filter((x) => names.includes(x.d[0])).reduce((a, x) => a + x.m[0], 0);
  return { opened: sum(["first_open"]), account: sum(SIGNUP_COMPLETED) };
}

async function gaOpensByDay(from: string, to: string) {
  const r = await runReport({
    dateRanges: [{ startDate: from, endDate: to }],
    dimensions: [{ name: "date" }],
    metrics: [{ name: "eventCount" }],
    dimensionFilter: { andGroup: { expressions: [iosOnly, events(["first_open"])] } },
    limit: 400,
  });
  return new Map(r.rows.map((x) => [`${x.d[0].slice(0, 4)}-${x.d[0].slice(4, 6)}-${x.d[0].slice(6)}`, x.m[0]]));
}

function steps(rows: StoreRow[], ga: { opened: number; account: number }, from: string, to: string): StoreStep[] {
  return [
    { key: "impressions", label: "Saw the app in the App Store", short: "impressions", detail: "Impressions", value: total(rows, "impressions", from, to), source: "App Store" },
    { key: "page_views", label: "Viewed the product page", short: "page views", detail: "Product page views", value: total(rows, "page_views", from, to), source: "App Store" },
    { key: "downloads", label: "Downloaded", short: "downloads", detail: "First-time downloads", value: total(rows, "first_downloads", from, to), source: "App Store" },
    { key: "opened", label: "Opened the app", short: "first opens", detail: "New iPhone users (first open)", value: ga.opened, source: "Google Analytics" },
    { key: "account", label: "Created an account", short: "accounts", detail: "Apple, Google or email sign-up", value: ga.account, source: "Google Analytics" },
  ];
}

// Returns null (and the section is hidden) when App Store data isn't available, so it never breaks a page.
export async function getStoreFunnel(period: PeriodKey): Promise<StoreFunnel | null> {
  if (!appStoreConfigured()) return null;
  try {
    return await buildStoreFunnel(period);
  } catch (e) {
    console.error("App Store funnel failed:", e);
    return null;
  }
}

async function buildStoreFunnel(period: PeriodKey): Promise<StoreFunnel | null> {
  // New files from Apple are pulled in at most once an hour. A failed check never blocks the page.
  await syncAppStore().catch((e) => console.error("App Store sync failed:", e));
  const latest = await latestStoreDay();
  if (!latest) return null;

  const yesterday = concreteDate("yesterday").replace(/(\d{4})(\d{2})(\d{2})/, "$1-$2-$3");
  const to = latest < yesterday ? latest : yesterday;
  const n = DAYS[period];
  const from = shift(to, -(n - 1));
  const prevTo = shift(from, -1);
  const prevFrom = shift(prevTo, -(n - 1));
  const trendFrom = shift(to, -(Math.max(n, 14) - 1));
  const earliest = [prevFrom, trendFrom].sort()[0];

  const [rows, ga, prevGa, opens] = await Promise.all([
    storeRows(earliest, to),
    gaSteps(from, to),
    gaSteps(prevFrom, prevTo),
    gaOpensByDay(trendFrom, to),
  ]);

  const cur = rows.filter((r) => r.day >= from && r.day <= to);
  const bySource = new Map<string, StoreSource>();
  for (const r of cur) {
    const s = bySource.get(r.source) ?? { source: r.source, impressions: 0, uniqueImpressions: 0, pageViews: 0, downloads: 0 };
    if (r.metric === "impressions") s.impressions += r.value;
    if (r.metric === "impressions_unique") s.uniqueImpressions += r.value;
    if (r.metric === "page_views") s.pageViews += r.value;
    if (r.metric === "first_downloads") s.downloads += r.value;
    bySource.set(r.source, s);
  }

  const trend = [];
  for (let d = trendFrom; d <= to; d = shift(d, 1)) {
    trend.push({ day: d, pageViews: total(rows, "page_views", d, d), downloads: total(rows, "first_downloads", d, d), opened: opens.get(d) ?? 0 });
  }

  return {
    from,
    to,
    steps: steps(rows, ga, from, to),
    prevSteps: steps(rows, prevGa, prevFrom, prevTo),
    installs: total(rows, "installs", from, to),
    redownloads: total(rows, "redownloads", from, to),
    deletions: total(rows, "deletions", from, to),
    sources: [...bySource.values()].filter((s) => s.impressions || s.pageViews || s.downloads).sort((a, b) => b.downloads - a.downloads || b.impressions - a.impressions),
    trend,
    lagDays: Math.round((Date.parse(yesterday) - Date.parse(to)) / DAY),
  };
}
