/**
 * Client HTTP ke server + seam "swap R" (docs/conventions.md §9).
 *
 * `AntrianApi` adalah antarmuka. Ada dua implementasi:
 *  - `createAntrianApi()` -> HTTP ke facade `/api/v1/apm/*`
 *  - `createMockApi()`    -> fixture lokal (src/server/mock.ts)
 *
 * Catatan: TIDAK ada request ke server yang dieksekusi di repo ini kecuali
 * `MOCK_API=0` diset eksplisit di environment BFF.
 */
import type { z } from "zod";
import { identifierKey } from "@/shared/mode";
import type {
  APMLookupResult,
  APMOptions,
  APMQueueBody,
  APMQueueResult,
  DoctorList,
  HadirRequest,
  HadirResult,
  PatientRef,
  Poli,
} from "@/shared/schema";
import {
  APMLookupResultSchema,
  APMOptionsSchema,
  APMQueueResultSchema,
  ApiErrorSchema,
  DoctorListSchema,
  envelope,
  HadirResultSchema,
  PoliSchema,
} from "@/shared/schema";

export interface AntrianApi {
  listPoli(): Promise<Poli[]>;
  listDoctors(poliId: string): Promise<DoctorList>;
  apmOptions(): Promise<APMOptions>;
  apmLookup(ref: PatientRef, pcare: boolean): Promise<APMLookupResult>;
  apmQueue(body: APMQueueBody): Promise<APMQueueResult>;
  apmHadir(body: HadirRequest): Promise<HadirResult>;
}

/** Error terstruktur dari server. `data` dipakai untuk ALREADY_REGISTERED. */
export class AntrianApiError extends Error {
  readonly code: string;
  readonly status: number;
  readonly data?: unknown;

  constructor(code: string, status: number, message: string, data?: unknown) {
    super(message);
    this.name = "AntrianApiError";
    this.code = code;
    this.status = status;
    this.data = data;
  }

  /** ALREADY_REGISTERED bukan kegagalan - ini nomor antrian yang sudah ada. */
  get isAlreadyRegistered(): boolean {
    return this.code === "ALREADY_REGISTERED";
  }
}

const RETRYABLE_CODES = new Set(["QUEUE_BUSY", "HADIR_BUSY"]);
const MAX_ATTEMPTS = 3;

/** Default Hadir timeout: must exceed the server's 45s route timeout. */
export const DEFAULT_HADIR_TIMEOUT_MS = 50_000;

/** The server health probe must fail fast; it runs from the settings dialog. */
export const DEFAULT_SERVER_HEALTH_TIMEOUT_MS = 5_000;

/**
 * Checks the unauthenticated `GET /healthz` of the server. The APM key is
 * not needed here; a wrong key still shows up on the first real APM request.
 */
export async function isServerBackendReady(
  baseUrl: string,
  options: { fetchImpl?: typeof fetch; timeoutMs?: number } = {},
): Promise<boolean> {
  if (baseUrl === "") return false;
  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? DEFAULT_SERVER_HEALTH_TIMEOUT_MS;
  try {
    const response = await fetchImpl(`${baseUrl}/healthz`, {
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) return false;
    const body = (await response.json()) as { status?: unknown };
    return body.status === "ok";
  } catch {
    return false;
  }
}

function isNetworkError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const message = error.message.toLowerCase();
  return (
    error.name === "TypeError" ||
    message.includes("fetch failed") ||
    message.includes("econnrefused") ||
    message.includes("etimedout") ||
    message.includes("socket")
  );
}

function isTimeoutError(error: unknown): boolean {
  return (
    error instanceof Error &&
    (error.name === "TimeoutError" ||
      error.name === "AbortError" ||
      error.message.toLowerCase().includes("timed out"))
  );
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Retry only for busy locks (`QUEUE_BUSY`, `HADIR_BUSY`) and network errors.
 *
 * `retryNetworkErrors: false` keeps ambiguous failures (timeout, lost
 * response) from being retried automatically; the operator decides instead.
 */
export async function withRetry<T>(
  fn: () => Promise<T>,
  options: {
    maxAttempts?: number;
    sleep?: (ms: number) => Promise<void>;
    retryNetworkErrors?: boolean;
  } = {},
): Promise<T> {
  const maxAttempts = options.maxAttempts ?? MAX_ATTEMPTS;
  const wait = options.sleep ?? sleep;
  const retryNetworkErrors = options.retryNetworkErrors ?? true;

  for (let attempt = 1; ; attempt += 1) {
    try {
      return await fn();
    } catch (error) {
      const retryable =
        error instanceof AntrianApiError
          ? RETRYABLE_CODES.has(error.code)
          : retryNetworkErrors && isNetworkError(error);
      if (!retryable || attempt >= maxAttempts) throw error;
      await wait(1000 * 2 ** (attempt - 1));
    }
  }
}

export interface AntrianApiOptions {
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  hadirTimeoutMs?: number;
}

class HttpAntrianApi implements AntrianApi {
  private readonly fetchImpl: typeof fetch;
  private readonly hadirTimeoutMs: number;

  constructor(
    private readonly baseUrl: string,
    private readonly apiKey: string,
    private readonly sleepImpl: (ms: number) => Promise<void>,
    options: AntrianApiOptions = {},
  ) {
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.hadirTimeoutMs = options.hadirTimeoutMs ?? DEFAULT_HADIR_TIMEOUT_MS;
  }

  private async request<T extends z.ZodType>(
    path: string,
    schema: T,
    init?: RequestInit,
    opts: { timeoutMs?: number; timeoutCode?: string } = {},
  ): Promise<z.infer<T>> {
    // Facade APM tidak bisa dipakai tanpa key. Gagal cepat dengan pesan yang
    // bisa ditindaklanjuti, bukan 503 dari server.
    if (this.apiKey === "") {
      throw new AntrianApiError("APM_NOT_CONFIGURED", 503, "APM_API_KEY belum diset di BFF");
    }

    let response: Response;
    try {
      response = await this.fetchImpl(`${this.baseUrl}${path}`, {
        ...init,
        headers: {
          "Content-Type": "application/json",
          "x-api-key": this.apiKey,
          ...init?.headers,
        },
        ...(opts.timeoutMs === undefined ? {} : { signal: AbortSignal.timeout(opts.timeoutMs) }),
      });
    } catch (error) {
      if (isTimeoutError(error)) {
        throw new AntrianApiError(
          opts.timeoutCode ?? "TIMEOUT",
          504,
          "Permintaan ke server melebihi batas waktu",
        );
      }
      throw error;
    }

    const raw: unknown = await response.json().catch(() => null);

    if (!response.ok) {
      const parsed = ApiErrorSchema.safeParse(raw);
      if (parsed.success) {
        throw new AntrianApiError(
          parsed.data.error.code,
          response.status,
          parsed.data.error.message,
          parsed.data.data,
        );
      }
      throw new AntrianApiError("INTERNAL_ERROR", response.status, `HTTP ${response.status}`);
    }

    const parsed = envelope(schema).safeParse(raw);
    if (!parsed.success) {
      throw new AntrianApiError(
        "BAD_RESPONSE",
        response.status,
        "respons server tidak sesuai kontrak",
        parsed.error.issues,
      );
    }
    // schema sudah memvalidasi bentuknya; cast ini hanya untuk tipe generik zod
    return (parsed.data as { data: z.infer<T> }).data;
  }

  listPoli(): Promise<Poli[]> {
    return withRetry(() => this.request("/api/v1/apm/poli", PoliSchema.array()), {
      sleep: this.sleepImpl,
    });
  }

  listDoctors(poliId: string): Promise<DoctorList> {
    return withRetry(
      () =>
        this.request(`/api/v1/apm/dokter?poli_id=${encodeURIComponent(poliId)}`, DoctorListSchema),
      { sleep: this.sleepImpl },
    );
  }

  apmOptions(): Promise<APMOptions> {
    return withRetry(() => this.request("/api/v1/apm/options", APMOptionsSchema), {
      sleep: this.sleepImpl,
    });
  }

  apmLookup(ref: PatientRef, pcare: boolean): Promise<APMLookupResult> {
    const query = new URLSearchParams({ pcare: String(pcare) });
    return withRetry(
      () =>
        this.request(`/api/v1/apm/lookup?${query.toString()}`, APMLookupResultSchema, {
          method: "POST",
          body: JSON.stringify({ [identifierKey(ref.type)]: ref.value }),
        }),
      { sleep: this.sleepImpl },
    );
  }

  apmQueue(body: APMQueueBody): Promise<APMQueueResult> {
    return withRetry(
      () =>
        this.request("/api/v1/apm/queue", APMQueueResultSchema, {
          method: "POST",
          body: JSON.stringify(body),
        }),
      { sleep: this.sleepImpl },
    );
  }

  apmHadir(body: HadirRequest): Promise<HadirResult> {
    return withRetry(
      () =>
        this.request(
          "/api/v1/apm/hadir",
          HadirResultSchema,
          {
            method: "POST",
            body: JSON.stringify({
              kode: body.kode,
              ...(body.visit_id === undefined ? {} : { visit_id: body.visit_id }),
            }),
          },
          { timeoutMs: this.hadirTimeoutMs, timeoutCode: "HADIR_TIMEOUT" },
        ),
      // A lost response is ambiguous; only HADIR_BUSY is retried.
      { sleep: this.sleepImpl, retryNetworkErrors: false },
    );
  }
}

export function createAntrianApi(
  baseUrl: string,
  apiKey = "",
  options: AntrianApiOptions = {},
): AntrianApi {
  return new HttpAntrianApi(
    baseUrl.replace(/\/+$/, ""),
    apiKey.trim(),
    options.sleep ?? sleep,
    options,
  );
}
