import { useEffect, useMemo, useRef, useState } from "react";
import { keepPreviousData, useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, seg } from "@/api/client";

export type Shape = "openai-chat" | "openai-responses" | "anthropic-messages" | "gemini";

export type Affinity = {
  source: "header" | "claude_code" | "codex" | "session_id" | "opencode" | "prompt_cache_key" | "prefix" | "none";
  mode: "on" | "off" | "control" | "none";
  preferred_served?: boolean;
};

export type Usage = { input: number; output: number; cache_read: number; cache_write: number; cache_write_long: number; reasoning: number };

export type Attempt = {
  seq: number;
  started_at: string;
  provider_id: string;
  provider: string;
  endpoint_id: string;
  endpoint: string;
  endpoint_url: string;
  upstream_key_id: string;
  upstream_key: string;
  wire_model: string;
  reported_model?: string;
  shape: Shape;
  status: number;
  error?: string;
  first_byte_ms?: number;
  duration_ms?: number;
  usage?: Usage;
  rule?: string;
  outcome?: string;
  reason?: string;
  action?: string;
  failure_headers?: Record<string, string>;
  failure_body?: string;
};

export type RequestRecord = {
  id: string;
  started_at: string;
  finished_at?: string;
  state: "in_progress" | "completed" | "interrupted";
  status: number;
  error?: { code: string; message: string };
  summary?: string;
  caller: { kind: "gateway_key" | "test"; gateway_key_id?: string; name: string };
  route: string;
  shape_in: Shape;
  shape_out?: Shape;
  model: string;
  pool?: string;
  stream: boolean;
  provider_id?: string;
  provider?: string;
  endpoint_id?: string;
  endpoint?: string;
  upstream_key_id?: string;
  upstream_key?: string;
  wire_model?: string;
  first_byte_ms?: number;
  duration_ms?: number;
  usage?: Usage;
  attempt_count: number;
  captured: boolean;
  attempts?: Attempt[];
  affinity?: Affinity;
};

export type RequestPage = { requests: RequestRecord[]; next_before?: string; cursor: number };

export type Stats = {
  requests: number;
  in_progress: number;
  succeeded: number;
  failed: number;
  retried: number;
  median_duration_ms?: number;
  median_first_byte_ms?: number;
  cache_hits: number;
  tokens: Usage & { total: number };
  groups?: StatsGroup[];
};

export type StatsGroup = {
  provider?: string;
  upstream_key_id?: string;
  upstream_key?: string;
  model?: string;
  caller?: { kind: "gateway_key" | "test"; gateway_key_id?: string; name: string };
  requests: number;
  cache_hits: number;
  tokens: Usage & { total: number };
};

export type CallerOption = { name: string; kind: "gateway_key" | "test"; gateway_key_id?: string; requests: number };
export type Option = { name: string; requests: number };
export type FilterOptions = { callers: CallerOption[]; providers: Option[]; pools: Option[]; models: Option[] };

export type CapturedBody = { content_type?: string; body: unknown; truncated?: boolean };
export type Capture = {
  request_id: string;
  captured_at: string;
  request: CapturedBody;
  response: CapturedBody & { status: number; stream?: string };
};

export type Query = {
  q?: string;
  caller?: string;
  provider?: string;
  pool?: string;
  model?: string;
  status?: string;
  since?: string;
  /** A fixed window instead of `since`: RFC 3339, `from` inclusive, `to` exclusive. */
  from?: string;
  to?: string;
};

export const keys = {
  all: ["requests"] as const,
  list: (q: Query) => ["requests", "list", q] as const,
  stats: (q: Query) => ["requests", "stats", q] as const,
  filters: (since?: string, from?: string, to?: string) => ["requests", "filters", since ?? "", from ?? "", to ?? ""] as const,
  one: (id: string) => ["requests", "one", id] as const,
  capture: (id: string) => ["requests", "capture", id] as const,
};

const PAGE = 100;
const POLL_MS = 2000;

const byNewest = (a: RequestRecord, b: RequestRecord) =>
  a.started_at === b.started_at ? (a.id < b.id ? 1 : -1) : a.started_at < b.started_at ? 1 : -1;

export function useRequestFeed(q: Query, live: boolean) {
  const pages = useInfiniteQuery({
    queryKey: keys.list(q),
    initialPageParam: "",
    queryFn: ({ pageParam, signal }) => api.get<RequestPage>("/api/requests", { signal, query: { ...q, before: pageParam, limit: PAGE } }),
    getNextPageParam: (last) => last.next_before ?? undefined,
    refetchOnWindowFocus: false,
    staleTime: Infinity,
    placeholderData: keepPreviousData,
  });
  const placeholder = pages.isPlaceholderData;

  const [changes, setChanges] = useState<Map<string, RequestRecord>>(new Map());
  const cursor = useRef<number | undefined>(undefined);
  const firstPage = pages.data?.pages[0];

  useEffect(() => {
    cursor.current = firstPage?.cursor;
    setChanges(new Map());
  }, [firstPage]);

  const qKey = JSON.stringify(q);
  useEffect(() => {
    if (!live || placeholder || cursor.current === undefined) return;
    let stopped = false;
    let paused = false;
    let timer: ReturnType<typeof setTimeout>;
    const ctrl = new AbortController();
    const tick = async () => {
      if (document.hidden) {
        paused = true;
        return;
      }
      try {
        for (let i = 0; i < 5 && !stopped; i++) {
          const from = cursor.current;
          if (from === undefined) return;
          const p = await api.get<RequestPage>("/api/requests", { signal: ctrl.signal, query: { ...q, changed_after: from, limit: PAGE } });
          if (stopped || cursor.current !== from) return;
          cursor.current = p.cursor;
          if (p.requests.length > 0) {
            setChanges((m) => {
              const n = new Map(m);
              for (const r of p.requests) n.set(r.id, r);
              return n;
            });
          }
          if (p.requests.length < PAGE) break;
        }
      } catch {} finally {
        if (!stopped) timer = setTimeout(tick, POLL_MS);
      }
    };
    const onVisibility = () => {
      if (document.hidden || !paused || stopped) return;
      paused = false;
      void tick();
    };
    document.addEventListener("visibilitychange", onVisibility);
    timer = setTimeout(tick, POLL_MS);
    return () => {
      stopped = true;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisibility);
      ctrl.abort();
    };
  }, [live, qKey, firstPage, placeholder]);

  const { rows, added } = useMemo(() => {
    const listed = pages.data?.pages.flatMap((p) => p.requests) ?? [];
    const added = new Set<string>();
    if (changes.size === 0) return { rows: listed, added };
    const seen = new Set<string>();
    const out: RequestRecord[] = [];
    for (const r of listed) {
      seen.add(r.id);
      out.push(changes.get(r.id) ?? r);
    }
    const extra = [...changes.values()].filter((r) => !seen.has(r.id));
    for (const r of extra) added.add(r.id);
    return { rows: extra.length ? [...extra, ...out].sort(byNewest) : out, added };
  }, [pages.data, changes]);

  return { pages, rows, added };
}

export function useRequestStats(q: Query, live: boolean) {
  return useQuery({
    queryKey: keys.stats(q),
    queryFn: ({ signal }) => api.get<Stats>("/api/requests/stats", { signal, query: q }),
    refetchInterval: live ? 5000 : false,
    placeholderData: keepPreviousData,
  });
}

export function useFilterOptions(since?: string, window?: { from: string; to: string }) {
  const from = window?.from;
  const to = window?.to;
  return useQuery({
    queryKey: keys.filters(since, from, to),
    queryFn: ({ signal }) => api.get<FilterOptions>("/api/requests/filters", { signal, query: window ? { from, to } : { since } }),
    staleTime: 30_000,
  });
}

export function useRequest(id: string | undefined, seed?: RequestRecord) {
  return useQuery({
    queryKey: keys.one(id ?? ""),
    enabled: !!id,
    queryFn: ({ signal }) => api.get<RequestRecord>(`/api/requests/${seg(id!)}`, { signal }),
    placeholderData: seed && seed.id === id ? { ...seed, attempts: undefined } : undefined,
    refetchInterval: (query) => (query.state.data?.state === "in_progress" ? 2000 : false),
  });
}

export function usePrefetchRequests(rows: (Pick<RequestRecord, "id" | "captured"> | undefined)[], { captures = false } = {}) {
  const client = useQueryClient();
  const ids = rows.filter((r) => !!r).map((r) => r.id).join(" ");
  const caps = captures ? rows.filter((r) => !!r?.captured).map((r) => r!.id).join(" ") : "";
  useEffect(() => {
    const split = (s: string) => (s ? s.split(" ") : []);
    for (const id of split(ids))
      void client.prefetchQuery({ queryKey: keys.one(id), queryFn: ({ signal }) => api.get<RequestRecord>(`/api/requests/${seg(id)}`, { signal }), staleTime: 60_000 });
    for (const id of split(caps))
      void client.prefetchQuery({ queryKey: keys.capture(id), queryFn: ({ signal }) => api.get<Capture>(`/api/requests/${seg(id)}/capture`, { signal }), staleTime: Infinity });
  }, [ids, caps, client]);
}

export function useCapture(id: string | undefined, captured: boolean) {
  return useQuery({
    queryKey: keys.capture(id ?? ""),
    enabled: !!id && captured,
    queryFn: ({ signal }) => api.get<Capture>(`/api/requests/${seg(id!)}/capture`, { signal }),
    staleTime: Infinity,
  });
}

type Setting = { name: string; value: number };

export function useCaptureDays() {
  return useQuery({
    queryKey: ["settings"],
    queryFn: ({ signal }) => api.get<{ settings: Setting[] }>("/api/settings", { signal }),
    select: (s) => s.settings.find((x) => x.name === "retention.captures_days")?.value,
    staleTime: 60_000,
  });
}
