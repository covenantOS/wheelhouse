import "@fontsource-variable/inter";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import "~/index.css";
import "../design/skin.css";
import "./approvals.css";
import { ConfirmStrip } from "./Approvals";
import { demoBatch } from "./index";

const confirms = demoBatch(3).map((request) => ({ ...request, confirm: true, offeredWindows: [] }));

it("a YOLO customer message is one line: Enter sends it, Send all sends the batch", async () => {
  const onAnswer = vi.fn();
  await using _screen = await render(<ConfirmStrip requests={confirms} onAnswer={onAnswer} />);
  const strip = page.getByRole("group", { name: "Customer messages waiting to send" });
  await expect.element(strip).toBeVisible();
  await expect.element(strip.getByText(/^Send to /)).toBeVisible();
  await expect.element(strip.getByText("2 more waiting")).toBeVisible();
  await vi.waitFor(() => expect(document.activeElement?.textContent).toBe("Send"));
  await userEvent.keyboard("{Enter}");
  expect(onAnswer).toHaveBeenLastCalledWith(confirms[0]!.id, "approve");
  await strip.getByRole("button", { name: "Send all 3" }).click();
  expect(onAnswer.mock.calls.filter(([, verdict]) => verdict === "approve")).toHaveLength(4);
  await strip.getByRole("button", { name: "Don't send" }).click();
  expect(onAnswer).toHaveBeenLastCalledWith(confirms[0]!.id, "deny");
});

it("renders nothing when no message waits", async () => {
  await using _screen = await render(<ConfirmStrip requests={[]} onAnswer={() => undefined} />);
  expect(document.querySelector(".wha-confirm")).toBeNull();
});
