/* oxlint-disable shadcn/no-unknown-classes -- Prototype page classes are defined in guestPages.css. */
import type { CSSProperties, ReactNode } from "react";

import { useBrowserSurfaceStore } from "~/browser/browserSurfaceStore";
import type { BrowserGuestRenderer } from "../../browser/tabHost";

export const designGuestRenderer: BrowserGuestRenderer = ({ tabId, initialUrl }) => (
  <DesignGuest tabId={tabId} url={initialUrl} />
);

function DesignGuest({ tabId, url }: { readonly tabId: string; readonly url: string | null }) {
  const presentation = useBrowserSurfaceStore((state) => state.byTabId[tabId]);
  if (!presentation?.visible || !presentation.rect)
    return <div data-fake-guest={tabId} data-fake-url={url ?? undefined} />;
  const { x, y, width, height } = presentation.rect;
  const style: CSSProperties = {
    left: x,
    top: y,
    width,
    height,
    zIndex: presentation.zIndex,
    borderRadius: presentation.cornerRadius,
    ...presentation.motion,
  };
  return (
    <div className="whg" data-fake-guest={tabId} data-fake-url={url ?? undefined} style={style}>
      <GuestPage url={url ?? ""} />
    </div>
  );
}

function GuestPage({ url }: { readonly url: string }): ReactNode {
  if (url.includes("harborlineelectric")) return <ClientSite />;
  if (url.includes("reviews")) return <ReviewsPage />;
  if (url.includes("performance")) return <SearchPage />;
  if (url.includes("keystonecloud.ai")) return <FlowPage />;
  return <DocPage url={url} />;
}

function ClientSite() {
  return (
    <div className="whg-site">
      <header className="whg-site-nav">
        <span className="whg-site-logo">
          <svg width="22" height="22" viewBox="0 0 22 22" aria-hidden="true">
            <path className="whg-ink-amber" d="M12.5 1 4 12.5h6L8.8 21 18 8.8h-6.2L12.5 1Z" />
          </svg>
          Harbor Line Electric
        </span>
        <nav>
          <a>Services</a>
          <a>EV chargers</a>
          <a>Reviews</a>
          <a>Service area</a>
        </nav>
        <a className="whg-site-phone">(813) 555-0142</a>
      </header>
      <section className="whg-site-hero">
        <div>
          <h1 data-ghost="headline">Licensed electricians in Tampa Bay</h1>
          <p>Panel upgrades, EV chargers and same-day repairs. Family owned since 1998.</p>
          <div className="whg-site-ctas">
            <a className="whg-btn is-primary" data-ghost="book">
              Book a visit
            </a>
            <a className="whg-btn">Call (813) 555-0142</a>
          </div>
          <div className="whg-site-proof">
            <span className="whg-stars">★★★★★</span> 4.9 from 612 reviews
          </div>
        </div>
        <svg className="whg-site-art" viewBox="0 0 360 280" aria-hidden="true">
          <rect className="whg-ink-navy" x="0" y="0" width="360" height="280" rx="18" />
          <circle className="whg-ink-amber" cx="282" cy="70" r="34" opacity="0.9" />
          <path className="whg-ink-roof" d="M60 220V140l90-62 90 62v80Z" />
          <path
            className="whg-line-amber"
            d="M44 146 150 72l106 74"
            strokeWidth="8"
            strokeLinejoin="round"
          />
          <rect className="whg-ink-amber" x="128" y="160" width="44" height="60" rx="4" />
          <path
            className="whg-line-steel"
            d="M268 220v-64m-14 0h28"
            strokeWidth="5"
            strokeLinecap="round"
          />
          <rect className="whg-ink-ground" x="0" y="220" width="360" height="60" />
        </svg>
      </section>
      <section className="whg-site-services">
        {[
          ["Panel upgrades", "200 amp service, permits handled"],
          ["EV chargers", "Level 2 installs in a day"],
          ["Generators", "Whole-home standby, hurricane ready"],
          ["Repairs", "Same-day for calls before noon"],
        ].map(([title, body]) => (
          <article key={title}>
            <strong>{title}</strong>
            <span>{body}</span>
          </article>
        ))}
      </section>
      <section className="whg-site-form" data-ghost="form">
        <strong>Request a quote</strong>
        <div className="whg-field">
          <label>Name</label>
          <span className="whg-input is-filled">Dana Whitfield</span>
        </div>
        <div className="whg-field">
          <label>Phone</label>
          <span className="whg-input is-filled">(727) 555-0188</span>
        </div>
        <div className="whg-field">
          <label>What do you need?</label>
          <span className="whg-input is-typing">EV charger in the garage, Tesla Model</span>
        </div>
      </section>
    </div>
  );
}

function ReviewsPage() {
  const reviews = [
    [
      "Marisol P.",
      "5",
      "Came out the same day our breaker kept tripping. Clear price before starting.",
    ],
    ["Greg T.", "5", "Installed our EV charger in four hours and cleaned up after."],
    ["Anh N.", "3", "Good work, but the tech arrived two hours past the window."],
  ];
  return (
    <div className="whg-doc">
      <div className="whg-doc-head">
        <h1>Reviews</h1>
        <span>Harbor Line Electric, Tampa</span>
      </div>
      <div className="whg-reviews">
        {reviews.map(([name, stars, body]) => (
          <article key={name}>
            <div>
              <strong>{name}</strong>
              <span className="whg-stars">{"★".repeat(Number(stars))}</span>
            </div>
            <p>{body}</p>
            <span className="whg-reply">No reply yet</span>
          </article>
        ))}
      </div>
    </div>
  );
}

function SearchPage() {
  const points = [12, 18, 15, 22, 19, 26, 31, 28, 34, 30, 38, 41, 37, 45];
  const max = 48;
  const path = points
    .map((value, index) => `${index === 0 ? "M" : "L"}${index * 40} ${120 - (value / max) * 110}`)
    .join(" ");
  return (
    <div className="whg-doc">
      <div className="whg-doc-head">
        <h1>Search performance</h1>
        <span>harborlineelectric.com, last 28 days</span>
      </div>
      <div className="whg-metrics">
        <div>
          <span>Clicks</span>
          <strong>1,284</strong>
        </div>
        <div>
          <span>Impressions</span>
          <strong>41.2K</strong>
        </div>
        <div>
          <span>Average position</span>
          <strong>7.4</strong>
        </div>
      </div>
      <svg
        className="whg-chart"
        viewBox="0 0 520 130"
        preserveAspectRatio="none"
        aria-hidden="true"
      >
        <path className="whg-line-chart" d={path} strokeWidth="2.5" strokeLinejoin="round" />
      </svg>
    </div>
  );
}

function FlowPage() {
  return (
    <div className="whg-doc">
      <div className="whg-doc-head">
        <h1>Today</h1>
        <span>Flow, 6 tasks</span>
      </div>
      <ul className="whg-tasks">
        {[
          "HLE-0142 Reply to three new reviews",
          "GSP-0088 Monthly report",
          "HLE-0139 EV charger landing page",
          "FAV-0012 Donor thank-you batch",
        ].map((task) => (
          <li key={task}>
            <span className="whg-check" />
            {task}
          </li>
        ))}
      </ul>
    </div>
  );
}

function DocPage({ url }: { readonly url: string }) {
  return (
    <div className="whg-doc">
      <div className="whg-doc-head">
        <h1>{new URL(url || "https://example.com").hostname}</h1>
      </div>
      <p className="whg-para" />
      <p className="whg-para is-short" />
      <p className="whg-para" />
    </div>
  );
}
