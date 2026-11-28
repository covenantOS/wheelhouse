import { useBrowserSurfaceStore } from "~/browser/browserSurfaceStore";
import type { BrowserGuestRenderer } from "../tabHost";

export const fakeGuestRenderer: BrowserGuestRenderer = ({ tabId, initialUrl }) => (
  <div data-fake-guest={tabId} data-fake-url={initialUrl} />
);

export const visualGuestRenderer: BrowserGuestRenderer = ({ tabId, initialUrl }) => (
  <VisualGuest tabId={tabId} initialUrl={initialUrl} />
);

function VisualGuest({
  tabId,
  initialUrl,
}: {
  readonly tabId: string;
  readonly initialUrl: string | null;
}) {
  const presentation = useBrowserSurfaceStore((state) => state.byTabId[tabId]);
  if (!presentation?.visible || !presentation.rect)
    return <div data-fake-guest={tabId} data-fake-url={initialUrl ?? undefined} />;
  const { x, y, width, height } = presentation.rect;
  return (
    <div
      data-fake-guest={tabId}
      data-fake-url={initialUrl ?? undefined}
      style={{
        position: "fixed",
        left: x,
        top: y,
        width,
        height,
        zIndex: presentation.zIndex,
        overflow: "hidden",
        borderRadius: presentation.cornerRadius,
        background: "#fff",
        color: "#1f2328",
        fontFamily: "-apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif",
      }}
    >
      <FakeWebsite url={initialUrl} compact={width < 600} />
    </div>
  );
}

function FakeWebsite({ url, compact }: { readonly url: string | null; readonly compact: boolean }) {
  if (url?.includes("electronjs")) return <ElectronDocument compact={compact} />;
  return <RepositoryDocument compact={compact} />;
}

function RepositoryDocument({ compact }: { readonly compact: boolean }) {
  return (
    <div style={{ minHeight: "100%", background: "#fff" }}>
      <div
        style={{
          height: 62,
          background: "#f6f8fa",
          borderBottom: "1px solid #d1d9e0",
          padding: "17px 24px",
        }}
      >
        <div
          style={{
            width: 210,
            height: 12,
            borderRadius: 4,
            background: "#59636e",
            marginBottom: 9,
          }}
        />
        <div
          style={{
            width: compact ? "60%" : "35%",
            height: 8,
            borderRadius: 4,
            background: "#d1d9e0",
          }}
        />
      </div>
      <div
        style={{ maxWidth: 980, margin: "0 auto", padding: compact ? "22px 18px" : "26px 30px" }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 9, fontSize: compact ? 16 : 20 }}>
          <span style={{ color: "#59636e" }}>mantrakp04</span>
          <span>/</span>
          <strong>t3code</strong>
          <span
            style={{
              border: "1px solid #d1d9e0",
              borderRadius: 10,
              padding: "1px 7px",
              color: "#59636e",
              fontSize: 10,
            }}
          >
            Public
          </span>
        </div>
        <div
          style={{
            display: "flex",
            gap: compact ? 14 : 26,
            marginTop: 22,
            borderBottom: "1px solid #d1d9e0",
            paddingBottom: 11,
            color: "#59636e",
            fontSize: 12,
          }}
        >
          <strong style={{ color: "#1f2328" }}>Code</strong>
          <span>Issues</span>
          <span>Pull requests</span>
          {!compact ? (
            <>
              <span>Actions</span>
              <span>Projects</span>
            </>
          ) : null}
        </div>
        <div
          style={{
            border: "1px solid #d1d9e0",
            borderRadius: 7,
            marginTop: 22,
            overflow: "hidden",
          }}
        >
          <div style={{ padding: "11px 14px", background: "#f6f8fa", fontSize: 11 }}>
            <strong>main</strong>
            <span style={{ marginLeft: 18, color: "#59636e" }}>Latest browser shell changes</span>
          </div>
          {[
            "apps  Browser windows and hosted tabs",
            "packages  Bridge contracts",
            "fork  Architecture and lane notes",
            ".gitignore  Generated files",
          ].map((row) => (
            <div
              key={row}
              style={{
                display: "flex",
                padding: "11px 14px",
                borderTop: "1px solid #eff2f5",
                fontSize: 11,
              }}
            >
              <span>{row}</span>
              <span style={{ marginLeft: "auto", color: "#59636e" }}>2 hours ago</span>
            </div>
          ))}
        </div>
        <h2 style={{ fontSize: 16, marginTop: 26 }}>T3 Code</h2>
        <p style={{ maxWidth: 560, color: "#59636e", fontSize: 12, lineHeight: 1.6 }}>
          A minimal GUI for coding agents. Connect your own providers, keep your conversation
          history, and work across every linked environment.
        </p>
      </div>
    </div>
  );
}

function ElectronDocument({ compact }: { readonly compact: boolean }) {
  return (
    <div
      style={{
        display: "grid",
        gridTemplateColumns: compact ? "1fr" : "190px 1fr",
        minHeight: "100%",
        background: "#fff",
      }}
    >
      {!compact ? (
        <aside
          style={{
            padding: 24,
            borderRight: "1px solid #e5e7eb",
            color: "#65758b",
            fontSize: 11,
            lineHeight: 2.5,
          }}
        >
          <strong style={{ color: "#2f3241" }}>Electron</strong>
          <br />
          API Reference
          <br />
          BrowserWindow
          <br />
          WebContents
          <br />
          <strong style={{ color: "#6657b8" }}>webview Tag</strong>
          <br />
          Session
        </aside>
      ) : null}
      <article style={{ padding: compact ? 24 : 34, maxWidth: 720 }}>
        <div style={{ color: "#65758b", fontSize: 10, marginBottom: 12 }}>API / Webview Tag</div>
        <h1
          style={{ margin: 0, color: "#2f3241", fontSize: compact ? 24 : 30, letterSpacing: -0.6 }}
        >
          webview Tag
        </h1>
        <p style={{ color: "#65758b", fontSize: 12, lineHeight: 1.7 }}>
          Display external web content in an isolated guest process while the host controls
          placement and visibility.
        </p>
        <h2 style={{ color: "#2f3241", fontSize: 16, marginTop: 28 }}>Example</h2>
        <pre
          style={{
            padding: 18,
            borderRadius: 8,
            background: "#f6f5fa",
            color: "#51457c",
            fontSize: 11,
            lineHeight: 1.8,
          }}
        >{`<webview src="https://github.com" partition="persist:space" />`}</pre>
        <h2 style={{ color: "#2f3241", fontSize: 16 }}>Methods</h2>
        {["getWebContentsId", "setAudioMuted", "goBack", "goForward"].map((method) => (
          <div
            key={method}
            style={{
              padding: "11px 0",
              borderBottom: "1px solid #ececf1",
              color: "#6657b8",
              fontSize: 11,
            }}
          >
            {method}
          </div>
        ))}
      </article>
    </div>
  );
}
