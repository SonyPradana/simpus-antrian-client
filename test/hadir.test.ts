import { describe, expect, test } from "bun:test";
import { AntrianApiError, createAntrianApi } from "@/server/antrian";
import { createMockApi } from "@/server/mock";
import {
  describeHadirResult,
  hadirLogFailure,
  hadirLogOutcome,
  isPatientLogHadirLocked,
} from "@/shared/hadir";
import { type HadirPCareStatus, type HadirResult, HadirResultSchema } from "@/shared/schema";

interface Call {
  url: string;
  init?: RequestInit;
}

function fakeFetch(handler: (call: Call, index: number) => Response | Promise<Response>) {
  const calls: Call[] = [];
  const fetchImpl = async (input: string | URL | Request, init?: RequestInit) => {
    const call: Call = { url: String(input), init };
    calls.push(call);
    return handler(call, calls.length - 1);
  };
  return { calls, fetchImpl: fetchImpl as typeof fetch };
}

function headerOf(call: Call | undefined, name: string): string | undefined {
  return (call?.init?.headers as Record<string, string> | undefined)?.[name];
}

const noSleep = async () => {};

function hadirResult(overrides: Partial<HadirResult> = {}): HadirResult {
  return HadirResultSchema.parse({
    status: "sent",
    local: { updated: true, kehadiran: "Hadir" },
    pcare: { status: "synced", attempts: 1, message: "CREATED" },
    warnings: [],
    visit_id: 123,
    ...overrides,
  });
}

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

const base = "http://apm.test:8080";

describe("apmHadir transport", () => {
  test("posts kode and visit_id to the APM hadir route", async () => {
    const { calls, fetchImpl } = fakeFetch(() => jsonResponse({ data: hadirResult() }));
    const api = createAntrianApi(base, "secret-key", { fetchImpl, sleep: noSleep });

    const result = await api.apmHadir({ kode: "A001", visit_id: 123 });

    expect(result).toEqual(hadirResult());
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe(`${base}/api/v1/apm/hadir`);
    expect(calls[0]?.init?.method).toBe("POST");
    expect(headerOf(calls[0], "x-api-key")).toBe("secret-key");
    expect(calls[0]?.init?.body).toBe(JSON.stringify({ kode: "A001", visit_id: 123 }));
  });

  test("omits visit_id when it is absent", async () => {
    const { calls, fetchImpl } = fakeFetch(() =>
      jsonResponse({ data: hadirResult({ visit_id: undefined }) }),
    );
    const api = createAntrianApi(base, "secret-key", { fetchImpl, sleep: noSleep });

    await api.apmHadir({ kode: "A001" });

    expect(calls[0]?.init?.body).toBe(JSON.stringify({ kode: "A001" }));
  });

  test("resolves a 200 with pcare failed and keeps the warnings", async () => {
    const payload = hadirResult({
      status: "already_present",
      pcare: { status: "failed", attempts: 1, message: "PCare timeout" },
      warnings: ["attendance log write failed"],
    });
    const { fetchImpl } = fakeFetch(() => jsonResponse({ data: payload }));
    const api = createAntrianApi(base, "secret-key", { fetchImpl, sleep: noSleep });

    await expect(api.apmHadir({ kode: "A001" })).resolves.toEqual(payload);
  });

  test("maps HADIR_NOT_FOUND to a non-retried AntrianApiError", async () => {
    const { calls, fetchImpl } = fakeFetch(() =>
      jsonResponse(
        { error: { code: "HADIR_NOT_FOUND", message: "queue not found for today" } },
        404,
      ),
    );
    const api = createAntrianApi(base, "secret-key", { fetchImpl, sleep: noSleep });

    try {
      await api.apmHadir({ kode: "ZZZ999" });
      throw new Error("expected HADIR_NOT_FOUND");
    } catch (error) {
      expect(error).toBeInstanceOf(AntrianApiError);
      expect((error as AntrianApiError).code).toBe("HADIR_NOT_FOUND");
      expect((error as AntrianApiError).status).toBe(404);
    }
    expect(calls).toHaveLength(1);
  });

  test("retries HADIR_BUSY without real backoff and then succeeds", async () => {
    const { calls, fetchImpl } = fakeFetch((_call, index) =>
      index === 0
        ? jsonResponse({ error: { code: "HADIR_BUSY", message: "try again" } }, 503)
        : jsonResponse({ data: hadirResult() }),
    );
    const api = createAntrianApi(base, "secret-key", { fetchImpl, sleep: noSleep });

    await expect(api.apmHadir({ kode: "A001" })).resolves.toEqual(hadirResult());
    expect(calls).toHaveLength(2);
  });

  test("turns a timeout into HADIR_TIMEOUT 504 without retrying", async () => {
    const timeout = Object.assign(new Error("The operation was aborted due to timeout"), {
      name: "TimeoutError",
    });
    const { calls, fetchImpl } = fakeFetch(() => {
      throw timeout;
    });
    const api = createAntrianApi(base, "secret-key", { fetchImpl, sleep: noSleep });

    try {
      await api.apmHadir({ kode: "A001" });
      throw new Error("expected HADIR_TIMEOUT");
    } catch (error) {
      expect(error).toBeInstanceOf(AntrianApiError);
      expect((error as AntrianApiError).code).toBe("HADIR_TIMEOUT");
      expect((error as AntrianApiError).status).toBe(504);
    }
    expect(calls).toHaveLength(1);
  });

  test("fails fast with APM_NOT_CONFIGURED when the key is empty", async () => {
    const { calls, fetchImpl } = fakeFetch(() => jsonResponse({ data: hadirResult() }));
    const api = createAntrianApi(base, "", { fetchImpl, sleep: noSleep });

    await expect(api.apmHadir({ kode: "A001" })).rejects.toMatchObject({
      code: "APM_NOT_CONFIGURED",
      status: 503,
    });
    expect(calls).toHaveLength(0);
  });
});

describe("describeHadirResult", () => {
  const cases: Array<{
    pcare: HadirPCareStatus;
    level: "success" | "warning";
    canRetry: boolean;
  }> = [
    { pcare: "synced", level: "success", canRetry: false },
    { pcare: "already_synced", level: "success", canRetry: false },
    { pcare: "duplicate", level: "warning", canRetry: false },
    { pcare: "failed", level: "warning", canRetry: true },
    { pcare: "unknown", level: "warning", canRetry: true },
    { pcare: "skipped", level: "warning", canRetry: true },
  ];

  for (const expected of cases) {
    test(`maps pcare ${expected.pcare}`, () => {
      const view = describeHadirResult(
        hadirResult({ pcare: { status: expected.pcare, attempts: 1 } }),
      );
      expect(view.level).toBe(expected.level);
      expect(view.canRetry).toBe(expected.canRetry);
      expect(view.message.length).toBeGreaterThan(0);
    });
  }

  test("keeps success for repaired and already_present overall statuses", () => {
    const repaired = describeHadirResult(
      hadirResult({ status: "repaired", pcare: { status: "synced", attempts: 1 } }),
    );
    expect(repaired.level).toBe("success");
    expect(repaired.message).toContain("disinkronkan ulang");

    const already = describeHadirResult(
      hadirResult({ status: "already_present", pcare: { status: "already_synced", attempts: 0 } }),
    );
    expect(already.level).toBe("success");
    expect(already.canRetry).toBe(false);
  });

  test("turns a successful PCare status with warnings into a non-retryable warning", () => {
    const view = describeHadirResult(
      hadirResult({ pcare: { status: "synced", attempts: 1 }, warnings: ["log write failed"] }),
    );
    expect(view.level).toBe("warning");
    expect(view.canRetry).toBe(false);
  });

  test("includes the pcare message as detail when present", () => {
    const view = describeHadirResult(
      hadirResult({ pcare: { status: "failed", attempts: 1, message: "PCare timeout" } }),
    );
    expect(view.message).toContain("PCare timeout");
  });
});

describe("hadirLogOutcome", () => {
  test("success maps to a final terkirim state", () => {
    expect(hadirLogOutcome(hadirResult())).toMatchObject({
      status: "terkirim",
      canRetry: false,
    });
  });

  test("duplicate stays a peringatan but is final", () => {
    const outcome = hadirLogOutcome(
      hadirResult({ pcare: { status: "duplicate", attempts: 1, message: "sudah terdaftar" } }),
    );
    expect(outcome.status).toBe("peringatan");
    expect(outcome.canRetry).toBe(false);
    expect(outcome.message).toContain("sudah terdaftar");
  });

  test("PCare sync failures are retryable peringatan, not gagal", () => {
    for (const pcare of ["failed", "unknown", "skipped"] as const) {
      const outcome = hadirLogOutcome(
        hadirResult({ pcare: { status: pcare, attempts: 1, message: "PCare timeout" } }),
      );
      expect(outcome.status).toBe("peringatan");
      expect(outcome.canRetry).toBe(true);
    }
  });

  test("a synced result with audit warnings is a final peringatan", () => {
    const outcome = hadirLogOutcome(
      hadirResult({ pcare: { status: "synced", attempts: 1 }, warnings: ["log write failed"] }),
    );
    expect(outcome.status).toBe("peringatan");
    expect(outcome.canRetry).toBe(false);
  });

  test("a failed request maps to a retryable gagal state", () => {
    expect(hadirLogFailure("HADIR_TIMEOUT")).toEqual({
      status: "gagal",
      message: "HADIR_TIMEOUT",
      canRetry: true,
    });
  });

  test("locks final states but keeps retryable warnings open", () => {
    expect(isPatientLogHadirLocked({ hadirStatus: "belum", hadirCanRetry: false })).toBe(false);
    expect(isPatientLogHadirLocked({ hadirStatus: "terkirim", hadirCanRetry: false })).toBe(true);
    expect(isPatientLogHadirLocked({ hadirStatus: "peringatan", hadirCanRetry: false })).toBe(true);
    expect(isPatientLogHadirLocked({ hadirStatus: "peringatan", hadirCanRetry: true })).toBe(false);
    expect(isPatientLogHadirLocked({ hadirStatus: "gagal", hadirCanRetry: true })).toBe(false);
  });
});

describe("mock apmHadir", () => {
  test("returns a schema-valid result for a queue code", async () => {
    const result = await createMockApi().apmHadir({ kode: "A001", visit_id: 42 });
    expect(result.pcare.status).toBe("synced");
    expect(result.visit_id).toBe(42);
    expect(() => HadirResultSchema.parse(result)).not.toThrow();
  });

  test("rejects a code that does not look like a queue number", async () => {
    await expect(createMockApi().apmHadir({ kode: "not-a-code" })).rejects.toMatchObject({
      code: "HADIR_NOT_FOUND",
      status: 404,
    });
  });
});
