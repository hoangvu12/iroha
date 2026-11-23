import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes, useLocation } from "react-router";
import { afterAll, afterEach, beforeAll, expect, test, vi } from "vitest";
import { SheetStackProvider } from "@/sheets/stack";
import type { Overview } from "./api";
import UsagePage from "./index";
import { SAMPLE_EXPLORE, SAMPLE_FILTER_OPTIONS, SAMPLE_HEALTH, SAMPLE_OVERVIEW } from "./samples";

const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });

const size = { clientWidth: Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientWidth"), clientHeight: Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientHeight") };
beforeAll(() => {
  Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, get: () => 1000 });
  Object.defineProperty(HTMLElement.prototype, "clientHeight", { configurable: true, get: () => 250 });
});
afterAll(() => {
  for (const [k, d] of Object.entries(size)) {
    if (d) Object.defineProperty(HTMLElement.prototype, k, d);
    else delete (HTMLElement.prototype as unknown as Record<string, unknown>)[k];
  }
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  localStorage.clear();
});

function iroha(overview: () => Overview = () => SAMPLE_OVERVIEW) {
  const fetch = vi.fn<typeof globalThis.fetch>(async (input) => {
    const url = new URL(String(input), "http://iroha.test");
    if (url.pathname === "/api/usage/overview") return json(overview());
    if (url.pathname === "/api/usage/health") return json(SAMPLE_HEALTH);
    if (url.pathname === "/api/usage/explore") return json(SAMPLE_EXPLORE);
    if (url.pathname === "/api/requests/filters") return json(SAMPLE_FILTER_OPTIONS);
    return json({});
  });
  vi.stubGlobal("fetch", fetch);
  return fetch;
}

const calls = (fetch: ReturnType<typeof iroha>, path: string) => fetch.mock.calls.map(([u]) => new URL(String(u), "http://iroha.test")).filter((u) => u.pathname === path);

function Where() {
  const l = useLocation();
  return <output aria-label="Where">{l.pathname + l.search}</output>;
}
const where = () => screen.getByRole("status", { name: "Where" }).textContent;

function renderUsage(url = "/usage") {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={[url]}>
        <SheetStackProvider>
          <Routes>
            <Route path="/usage" element={<UsagePage />} />
            <Route path="*" element={null} />
          </Routes>
          <Where />
        </SheetStackProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

async function tabTo(user: ReturnType<typeof userEvent.setup>, name: RegExp) {
  await waitFor(() => expect(screen.getByRole("button", { name }).closest("[inert]")).toBeNull());
  for (let i = 0; i < 80; i++) {
    const el = document.activeElement;
    if (el instanceof HTMLElement && name.test(el.getAttribute("aria-label") ?? "")) return el;
    await user.tab();
  }
  throw new Error(`never reached ${name}`);
}

const without = (o: Partial<Overview>) => () => ({ ...structuredClone(SAMPLE_OVERVIEW), ...o });

test("tabs live in the URL: Health asks for health with the same range and filters, and its hero picks the chart", async () => {
  const fetch = iroha();
  const user = userEvent.setup();
  renderUsage("/usage?range=24h&caller=Vu");
  expect(await screen.findByRole("tab", { name: /Cost at list price/ })).toBeTruthy();

  await user.click(screen.getByRole("tab", { name: "Health" }));
  expect(where()).toBe("/usage?range=24h&caller=Vu&tab=health");
  await screen.findByRole("tab", { name: /^Failed after 200/ });
  const q = calls(fetch, "/api/usage/health")[0].searchParams;
  expect([q.get("since"), q.getAll("caller")]).toEqual(["24h", ["Vu"]]);

  await user.click(screen.getByRole("tab", { name: /^Retried/ }));
  expect(where()).toContain("metric=retried");
  expect(screen.getByRole("tab", { name: /^Retried/ }).getAttribute("aria-selected")).toBe("true");

  await user.click(screen.getByRole("tab", { name: "Overview" }));
  expect(where()).toBe("/usage?range=24h&caller=Vu");
});

test("a cost opens the price behind it on keyboard focus, unit prices unrounded", async () => {
  const o = structuredClone(SAMPLE_OVERVIEW);
  o.models[0].prices[0].cache_read = 0.125;
  iroha(() => o);
  const user = userEvent.setup();
  renderUsage();
  await screen.findByRole("button", { name: /^Cost of gpt-6.1-sol/ });
  await tabTo(user, /^Cost of gpt-6.1-sol/);
  const card = await screen.findByRole("dialog");
  expect(within(card).getByText("openai/gpt-6.1-sol")).toBeTruthy();
  expect(within(card).getByText("Cost at list price")).toBeTruthy();
  expect(within(card).getByText("17.6M × $2.00")).toBeTruthy();
  expect(within(card).getByText("11M × $0.125")).toBeTruthy();

  await user.tab();
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
});

test("models that would share a short name show their full names in the table and in Rising and falling", async () => {
  const o = structuredClone(SAMPLE_OVERVIEW);
  o.models.push({ ...structuredClone(o.models[1]), model: "zai/glm-5.3", provider: "zai" });
  iroha(() => o);
  renderUsage();
  expect(await screen.findByRole("button", { name: /^Cost of deepai\/glm-5.3:/ })).toBeTruthy();
  expect(screen.getByRole("button", { name: /^Cost of zai\/glm-5.3:/ })).toBeTruthy();
  expect(screen.queryByRole("button", { name: /^Cost of glm-5.3:/ })).toBeNull();
  expect(screen.getAllByTitle("deepai/glm-5.3").some((el) => el.textContent === "deepai/glm-5.3")).toBe(true);
});

test("an unpriced model says why it has no cost", async () => {
  iroha();
  const user = userEvent.setup();
  renderUsage();
  const name = "Cost of theos-1: unpriced";
  await waitFor(() => expect(screen.getByRole("button", { name }).closest("[inert]")).toBeNull());
  await user.keyboard("{Shift>}{Tab}{/Shift}");
  act(() => screen.getByRole("button", { name }).focus());
  expect(within(await screen.findByRole("dialog")).getByText("No price on models.dev")).toBeTruthy();
});

test("a day's bar opens a menu whose View Requests link carries that day's window", async () => {
  iroha();
  const user = userEvent.setup();
  renderUsage();
  await screen.findByRole("button", { name: /^Sat, Nov 21: Cost at list price/ });
  await tabTo(user, /^Sat, Nov 21: Cost at list price/);
  await user.keyboard("{Enter}");

  const link = await screen.findByRole("menuitem", { name: "View Requests" });
  expect(link.getAttribute("href")).toBe("/requests?from=2026-11-21T00%3A00%3A00.000Z&to=2026-11-22T00%3A00%3A00.000Z");
  expect(screen.getByRole("menuitem", { name: "Open in Explore" }).getAttribute("href")).toBe("/usage?tab=explore&metric=cost&group=model");
});

test("Explore exports its table as CSV, built from what it shows", async () => {
  iroha();
  const user = userEvent.setup();
  const blobs: Blob[] = [];
  vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: (b: Blob) => (blobs.push(b), "blob:usage"), revokeObjectURL: () => {} }));
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
  renderUsage("/usage?tab=explore&metric=duration&p=90&group=provider");

  expect(await screen.findByRole("heading", { name: "Duration P90 by Provider, per day" })).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "Export CSV" }));
  const lines = (await blobs[0].text()).trim().split("\r\n");
  expect(lines[0]).toBe(["Provider", '"Duration P90 (ms), 7 days"', "Requests", ...SAMPLE_EXPLORE.range.buckets].join(","));
  const first = SAMPLE_EXPLORE.rows[0];
  expect(lines[1].startsWith(`${first.group},${first.value},${first.requests},`)).toBe(true);
  expect(lines).toHaveLength(SAMPLE_EXPLORE.rows.length + 1);
});

test("a new install says there are no Requests yet and offers a Gateway Key", async () => {
  iroha(without({ totals: { ...SAMPLE_OVERVIEW.totals, requests: 0 }, series: [], models: [], callers: [], movers: [], range: { ...SAMPLE_OVERVIEW.range, first_request_at: null } }));
  const user = userEvent.setup();
  renderUsage();
  expect(await screen.findByText("No Requests yet")).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "New Gateway Key" }));
  expect(await screen.findByRole("dialog", { name: "New Gateway Key" })).toBeTruthy();
});

test("filters that match nothing name themselves and clear", async () => {
  iroha(without({ totals: { ...SAMPLE_OVERVIEW.totals, requests: 0 }, series: [], models: [], callers: [], movers: [] }));
  const user = userEvent.setup();
  renderUsage("/usage?caller=studyon&provider=gemini");
  expect(await screen.findByText("studyon sent nothing to gemini in the last 7 days.")).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "Clear filters" }));
  expect(where()).toBe("/usage");
});

test("prices that didn't load say why, chart Requests instead, and Try again asks again", async () => {
  const fetch = iroha(without({ prices: { source: "models.dev", loaded: false, refreshed_at: null, error: "models.dev answered 503" }, totals: { ...SAMPLE_OVERVIEW.totals, cost: null } }));
  const user = userEvent.setup();
  renderUsage();
  expect(await screen.findByText("Couldn't load prices from models.dev")).toBeTruthy();
  expect(screen.getByText("models.dev answered 503")).toBeTruthy();
  expect(screen.getByRole("tab", { name: /^Requests/ }).getAttribute("aria-selected")).toBe("true");
  expect(screen.queryByText("Unpriced")).toBeNull();
  expect(screen.getByLabelText("Cost of gpt-6.1-sol: prices not loaded").textContent).toBe("–");
  const before = calls(fetch, "/api/usage/overview").length;
  await user.click(screen.getByRole("button", { name: "Try again" }));
  await waitFor(() => expect(calls(fetch, "/api/usage/overview").length).toBe(before + 1));
});

test("a range reaching before the first Request says where history starts", async () => {
  iroha(without({ range: { ...SAMPLE_OVERVIEW.range, first_request_at: "2026-11-19T09:12:00Z" } }));
  renderUsage();
  expect(await screen.findByText(/History starts Nov 19/)).toBeTruthy();
});

test("the skeleton waits about a second before it shows", async () => {
  vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>(() => {})));
  const { container } = render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter initialEntries={["/usage"]}>
        <SheetStackProvider>
          <UsagePage />
        </SheetStackProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  const busy = await waitFor(() => {
    const el = container.querySelector("[aria-busy=true]");
    expect(el).toBeTruthy();
    return el!;
  });
  expect(busy.classList.contains("skeleton-hold-long")).toBe(true);
});
