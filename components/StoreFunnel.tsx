import Link from "next/link";
import { Card } from "./Shell";
import { Delta, LineChart } from "./charts";
import { change, fmtN, fmtPct, share } from "@/lib/format";
import type { StoreFunnel as Data } from "@/lib/storefunnel";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const day = (d: string) => `${MONTHS[+d.slice(5, 7) - 1]} ${+d.slice(8)}`;
export const storeSpan = (f: Data) => (f.from === f.to ? day(f.to) : `${day(f.from)} – ${day(f.to)}`);

function Steps({ f }: { f: Data }) {
  const top = f.steps[0].value || 1;
  return (
    <div className="sfunnel">
      {f.steps.map((s, i) => {
        const prev = f.steps[i - 1];
        const rate = prev ? share(s.value, prev.value) : 100;
        return (
          <div key={s.key} className="sstep">
            <span>
              {s.label}
              <br />
              <small className="muted">{s.detail} · {s.source}</small>
            </span>
            <div className={`sbar ${s.source === "App Store" ? "store" : "ga"}`}>
              <i style={{ width: `${Math.max((s.value / top) * 100, 1.5)}%` }} />
            </div>
            <span className="sval">
              <b>{fmtN(s.value)}</b>
              <Delta value={change(s.value, f.prevSteps[i].value)} />
            </span>
            <span className="srate">
              {prev ? (
                <>
                  <b>{fmtPct(rate, rate < 10 ? 1 : 0)}</b> of {prev.short}
                </>
              ) : (
                "start"
              )}
            </span>
          </div>
        );
      })}
    </div>
  );
}

export function StoreFunnelCompact({ f, href }: { f: Data; href: string }) {
  const [, views, downloads, opened, account] = f.steps;
  return (
    <section className="card">
      <div className="card-h">
        <h2>From the App Store to a new user</h2>
        <div className="card-tools">
          <span className="src">iPhone · {storeSpan(f)}</span>
          <Link href={href} className="src">Full funnel →</Link>
        </div>
      </div>
      <Steps f={f} />
      <p className="note">
        Of every 100 people who view the product page, <b>{fmtN(share(downloads.value, views.value))}</b> download the app,{" "}
        <b>{fmtN(share(opened.value, views.value))}</b> open it and <b>{fmtN(share(account.value, views.value))}</b> create an account.
      </p>
    </section>
  );
}

export function StoreFunnelFull({ f }: { f: Data }) {
  const [impr, views, downloads, opened, account] = f.steps;
  const days = Math.round((Date.parse(f.to) - Date.parse(f.from)) / 86_400_000) + 1;
  return (
    <>
      <Card title="From the App Store to a new user" src={`iPhone · ${storeSpan(f)} · App Store Connect + Google Analytics`} csv>
        <Steps f={f} />
        <table hidden>
          <tbody>
            <tr><th>Step</th><th>Measure</th><th>Source</th><th>Count</th><th>Previous period</th></tr>
            {f.steps.map((s, i) => (
              <tr key={s.key}><td>{s.label}</td><td>{s.detail}</td><td>{s.source}</td><td>{s.value}</td><td>{f.prevSteps[i].value}</td></tr>
            ))}
          </tbody>
        </table>
        <div className="kpis skpis">
          <div className="kpi"><span className="l">Impression → page view</span><span className="v">{fmtPct(share(views.value, impr.value))}</span></div>
          <div className="kpi"><span className="l">Page view → download</span><span className="v">{fmtPct(share(downloads.value, views.value))}</span></div>
          <div className="kpi"><span className="l">Download → opened the app</span><span className="v">{fmtPct(share(opened.value, downloads.value))}</span></div>
          <div className="kpi"><span className="l">Download → account</span><span className="v">{fmtPct(share(account.value, downloads.value))}</span></div>
        </div>
        <p className="note">
          Arrows compare with the {days === 1 ? "day" : `${days} days`} before.
          Some people download straight from search results without opening the product page, so downloads are not a strict subset
          of page views.
        </p>
      </Card>

      <div className="grid g2">
        <Card title="Page views, downloads and first opens by day" src="iPhone">
          <LineChart
            labels={f.trend.map((t) => day(t.day))}
            format={fmtN}
            area={false}
            series={[
              { name: "Product page views", values: f.trend.map((t) => t.pageViews), color: "--c2" },
              { name: "First-time downloads", values: f.trend.map((t) => t.downloads), color: "--accent" },
              { name: "Opened the app", values: f.trend.map((t) => t.opened), color: "--c3" },
            ]}
          />
        </Card>

        <Card title="Where App Store visitors come from" src={`App Store Connect · ${storeSpan(f)}`} csv>
          <div className="tbl">
            <table>
              <thead>
                <tr><th>Source</th><th>Impressions</th><th>Page views</th><th>Downloads</th><th>Conversion</th></tr>
              </thead>
              <tbody>
                {f.sources.map((s) => (
                  <tr key={s.source}>
                    <td>{s.source}</td>
                    <td>{fmtN(s.impressions)}</td>
                    <td>{fmtN(s.pageViews)}</td>
                    <td>{fmtN(s.downloads)}</td>
                    <td>{s.uniqueImpressions ? fmtPct(share(s.downloads, s.uniqueImpressions)) : "–"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="note">
            Conversion uses Apple’s definition: first-time downloads ÷ unique impressions. Apple Search Ads traffic is counted
            under App Store search.
          </p>
        </Card>
      </div>

      <div className="kpis">
        <div className="kpi">
          <span className="l">Installs</span>
          <span className="v">{fmtN(f.installs)}</span>
          <span className="src">Every install, including reinstalls, restores and extra devices</span>
        </div>
        <div className="kpi">
          <span className="l">Redownloads</span>
          <span className="v">{fmtN(f.redownloads)}</span>
          <span className="src">People who had the app before</span>
        </div>
        <div className="kpi">
          <span className="l">Deletions</span>
          <span className="v">{fmtN(f.deletions)}</span>
          <span className="src">Times the app was deleted</span>
        </div>
      </div>
      <p className="note">
        App Store numbers come from Apple’s daily reports, which arrive 1–2 days late, so this section runs to {day(f.to)}
        {f.lagDays > 0 ? ` (${f.lagDays} day${f.lagDays > 1 ? "s" : ""} behind the rest of the dashboard)` : ""}. Apple leaves very small
        counts out of these reports for privacy, so totals can be a little below App Store Connect. App Store numbers are iPhone
        only, so “Opened the app” and “Created an account” are iPhone only too, whatever the platform filter says. Installs
        are larger than downloads because they include reinstalls and extra devices, so they are not a step in the funnel.
      </p>
    </>
  );
}
