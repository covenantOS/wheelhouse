import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { render } from "../../../../test/render";
import "~/index.css";
import { BrowserShell } from "../shell/BrowserShell";
import { createFakeBrowserSnapshot, createFakeSlpBrowserBridge } from "../shell/fakeBridge";
import { fakeGuestRenderer } from "../shell/fakeGuestRenderer";
import "../shell/browserShell.css";

async function mountShell(
  suggest: readonly string[] = [],
  onSuggest: (query: string) => void = () => undefined,
) {
  const snapshot = createFakeBrowserSnapshot();
  const windowId = snapshot.windows[0]?.id;
  if (!windowId) throw new Error("Fake browser window missing");
  const fake = createFakeSlpBrowserBridge(snapshot);
  const bridge = {
    ...fake.bridge,
    searchSuggestions: async (input: { readonly query: string }) => {
      onSuggest(input.query);
      return suggest;
    },
  };
  const screen = await render(
    <BrowserShell windowId={windowId} bridge={bridge} guestRenderer={fakeGuestRenderer} />,
  );
  await expect.element(screen.getByRole("region", { name: "Favorites" })).toBeVisible();
  return { screen, fake };
}

const commandBar = (screen: Awaited<ReturnType<typeof mountShell>>["screen"]) =>
  screen.getByRole("dialog", { name: "Command bar" });

it("opens the command bar on Ctrl+T without creating a tab, and Escape closes it", async () => {
  const { screen, fake } = await mountShell();
  await using _screen = screen;
  const before = fake.readSnapshot().items.length;
  await userEvent.keyboard("{Control>}t{/Control}");
  await expect.element(commandBar(screen)).toBeVisible();
  await expect
    .element(screen.getByRole("textbox", { name: /Search Google or enter address/ }))
    .toHaveFocus();
  expect(fake.readSnapshot().items.length).toBe(before);
  await userEvent.keyboard("{Escape}");
  await vi.waitFor(() => expect(commandBar(screen).query()).toBeNull());
  expect(fake.readSnapshot().items.length).toBe(before);
});

it("opens the command bar from the sidebar New tab row", async () => {
  const { screen, fake } = await mountShell();
  await using _screen = screen;
  const before = fake.readSnapshot().items.length;
  await userEvent.click(screen.getByRole("button", { name: "New tab" }).first());
  await expect.element(commandBar(screen)).toBeVisible();
  expect(fake.readSnapshot().items.length).toBe(before);
});

it("searches Google for plain text and opens a typed domain directly", async () => {
  const { screen, fake } = await mountShell();
  await using _screen = screen;
  await userEvent.keyboard("{Control>}t{/Control}");
  await expect.element(commandBar(screen)).toBeVisible();
  await userEvent.keyboard("hi{Enter}");
  await vi.waitFor(() =>
    expect(
      fake
        .readSnapshot()
        .items.some((item) => item.url?.startsWith("https://www.google.com/search?q=hi")),
    ).toBe(true),
  );

  await userEvent.keyboard("{Control>}t{/Control}");
  await expect.element(commandBar(screen)).toBeVisible();
  await userEvent.keyboard("github.com{Enter}");
  await vi.waitFor(() =>
    expect(fake.readSnapshot().items.some((item) => item.url === "https://github.com")).toBe(true),
  );
});

it("sends text to the agent only through the ? prefix or Tab", async () => {
  const { screen, fake } = await mountShell();
  await using _screen = screen;
  const asked: string[] = [];
  window.addEventListener("slp-browser:ask-agent", (event) =>
    asked.push((event as CustomEvent<{ text: string }>).detail.text),
  );
  const before = fake.readSnapshot().items.length;
  await userEvent.keyboard("{Control>}t{/Control}");
  await expect.element(commandBar(screen)).toBeVisible();
  await userEvent.keyboard("?summarize this{Enter}");
  await vi.waitFor(() => expect(asked).toEqual(["summarize this"]));
  expect(fake.readSnapshot().items.length).toBe(before);

  await userEvent.keyboard("{Control>}t{/Control}");
  await expect.element(commandBar(screen)).toBeVisible();
  await userEvent.keyboard("draft a reply{Tab}{Enter}");
  await vi.waitFor(() => expect(asked).toEqual(["summarize this", "draft a reply"]));
  expect(fake.readSnapshot().items.length).toBe(before);
});

it("toggles the sidebar with Ctrl+S", async () => {
  const { screen, fake } = await mountShell();
  await using _screen = screen;
  const collapsed = () => fake.readSnapshot().windows[0]?.sidebarCollapsed;
  expect(collapsed()).toBe(false);
  await userEvent.keyboard("{Control>}s{/Control}");
  await vi.waitFor(() => expect(collapsed()).toBe(true));
  await userEvent.keyboard("{Control>}s{/Control}");
  await vi.waitFor(() => expect(collapsed()).toBe(false));
});

it("lists search, suggestions and agent for 'hi' with no commands, and Enter on a suggestion searches it", async () => {
  const { screen, fake } = await mountShell(["hindi", "hilton"]);
  await using _screen = screen;
  await userEvent.keyboard("{Control>}t{/Control}");
  await expect.element(commandBar(screen)).toBeVisible();
  await userEvent.keyboard("hi");
  await expect.element(screen.getByRole("option", { name: /hindi/ })).toBeVisible();
  const rows = () =>
    [...document.querySelectorAll(".slp-command-result")].map((row) => row.textContent ?? "");
  expect(rows()[0]).toContain("Search Google for hi");
  expect(rows().at(-1)).toContain("Ask agent: hi");
  expect(rows().some((row) => /Archive active tab|Pin active tab|Toggle sidebar/.test(row))).toBe(
    false,
  );
  await userEvent.keyboard("{ArrowDown}");
  await vi.waitFor(() =>
    expect(document.querySelector(".slp-command-result.is-selected")?.textContent).toContain(
      "hindi",
    ),
  );
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() =>
    expect(
      fake
        .readSnapshot()
        .items.some((item) => item.url === "https://www.google.com/search?q=hindi"),
    ).toBe(true),
  );
});

it("sends no suggestion query for a pasted address or credential, and still suggests for plain text", async () => {
  const queries: string[] = [];
  const { screen } = await mountShell(["hindi"], (query) => queries.push(query));
  await using _screen = screen;
  await userEvent.keyboard("{Control>}t{/Control}");
  await expect.element(commandBar(screen)).toBeVisible();
  const input = screen.getByRole("textbox", { name: /Search Google or enter address/ });
  for (const pasted of [
    "https://internal.example/reset?token=abc123",
    "http://192.168.1.20:8080/admin",
    "password: hunter2hunter2",
    "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N",
  ]) {
    await userEvent.fill(input, pasted);
    await expect.element(input).toHaveValue(pasted);
  }
  await userEvent.fill(input, "hi");
  await vi.waitFor(() => expect(queries).toContain("hi"));
  expect(queries.every((query) => !/[:./=]/.test(query))).toBe(true);
});
