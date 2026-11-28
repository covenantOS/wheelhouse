import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { render } from "../../../test/render";

import { APPROVALS_HTTP_PREFIX } from "@t3tools/contracts";

import { installAreaClient } from "../history/areaClient";
import { GhostPreview } from "./Approvals";
import { resetApprovalsStore, useApprovals } from "./client";
import { DEMO_APPROVAL_REQUESTS, EMPTY_APPROVALS } from "./model";

function LiveApproval() {
  const approvals = useApprovals();
  return (
    <div>
      <output aria-label="Pending count">
        {approvals.ready ? approvals.state.pending.length : "loading"}
      </output>
      {approvals.ghost ? <GhostPreview frame={approvals.ghost} /> : null}
      <button type="button" onClick={() => void approvals.setMode("everything", "hour")}>
        Start everything
      </button>
    </div>
  );
}

it("reads split NDJSON events, draws a ghost and sends the real mode route", async () => {
  using _cleanup = {
    [Symbol.dispose]: () => {
      resetApprovalsStore();
      installAreaClient(null);
      vi.unstubAllGlobals();
    },
  };
  resetApprovalsStore();
  installAreaClient(null);
  const calls: string[] = [];
  const ghost = {
    lane: "actions",
    event: {
      _tag: "Ghost",
      phase: "show",
      runKey: "demo-run",
      stepId: "reply-step",
      speed: "normal",
      debugger: false,
      irreversible: true,
      vetoMs: 0,
      target: { x: 12, y: 30, width: 180, height: 36, typedText: "••••••••" },
    },
  };
  const packet = `${JSON.stringify(ghost)}\n`;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(String(input), window.location.href).pathname;
      calls.push(`${init?.method ?? "GET"} ${path}`);
      if (path === APPROVALS_HTTP_PREFIX) {
        return Response.json({ ...EMPTY_APPROVALS, pending: DEMO_APPROVAL_REQUESTS.slice(0, 1) });
      }
      if (path === `${APPROVALS_HTTP_PREFIX}/events`) {
        return new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              const encoded = new TextEncoder().encode(packet);
              controller.enqueue(encoded.slice(0, 23));
              controller.enqueue(encoded.slice(23));
            },
          }),
          { headers: { "content-type": "application/x-ndjson" } },
        );
      }
      if (path === `${APPROVALS_HTTP_PREFIX}/modes` && init?.method === "POST") {
        return Response.json({ ok: true });
      }
      return new Response(null, { status: 404 });
    }),
  );
  await using _screen = await render(<LiveApproval />);
  await expect.element(page.getByLabelText("Pending count")).toHaveTextContent("1");
  await expect.element(page.getByText("Agent action")).toBeVisible();
  await page.getByRole("button", { name: "Start everything" }).click();
  await vi.waitFor(() => {
    expect(calls).toContain(`POST ${APPROVALS_HTTP_PREFIX}/modes`);
  });
});
