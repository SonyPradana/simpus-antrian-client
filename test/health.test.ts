import { afterEach, describe, expect, test } from "bun:test";
import { isServerBackendReady } from "@/server/antrian";
import { api } from "@/web/lib/api";

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
});

describe("api.health", () => {
  test("unwraps the BFF data envelope", async () => {
    const payload = {
      status: "ok",
      mock: false,
      apmConfigured: true,
      printBackendReady: true,
      printEnabled: true,
      hadirEnabled: true,
    };
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ data: payload }), {
        headers: { "Content-Type": "application/json" },
      })) as unknown as typeof fetch;

    await expect(api.health()).resolves.toEqual(payload);
  });
});

describe("isServerBackendReady", () => {
  test("accepts only an ok healthz payload", async () => {
    const calls: string[] = [];
    const ok = (async (input: string | URL | Request) => {
      calls.push(String(input));
      return new Response(JSON.stringify({ status: "ok" }));
    }) as unknown as typeof fetch;

    await expect(isServerBackendReady("http://server.test:8080", { fetchImpl: ok })).resolves.toBe(
      true,
    );
    expect(calls[0]).toBe("http://server.test:8080/healthz");

    const degraded = (async () =>
      new Response(JSON.stringify({ status: "degraded" }))) as unknown as typeof fetch;
    await expect(
      isServerBackendReady("http://server.test:8080", { fetchImpl: degraded }),
    ).resolves.toBe(false);

    const unavailable = (async () =>
      new Response(JSON.stringify({ status: "ok" }), { status: 503 })) as unknown as typeof fetch;
    await expect(
      isServerBackendReady("http://server.test:8080", { fetchImpl: unavailable }),
    ).resolves.toBe(false);
  });

  test("returns false for an empty base URL and network errors", async () => {
    let called = false;
    const anyResponse = (async () => {
      called = true;
      return new Response("{}");
    }) as unknown as typeof fetch;
    await expect(isServerBackendReady("", { fetchImpl: anyResponse })).resolves.toBe(false);
    expect(called).toBe(false);

    const failing = (async () => {
      throw new Error("offline");
    }) as unknown as typeof fetch;
    await expect(
      isServerBackendReady("http://server.test:8080", { fetchImpl: failing }),
    ).resolves.toBe(false);
  });
});
