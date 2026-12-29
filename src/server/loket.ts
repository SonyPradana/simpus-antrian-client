/**
 * HTTP client for the print terminal (Cetak Antrian). All requests come from
 * the BFF, never the browser.
 *
 * Print posts JSON to the simpus-antrian-touch print server: `POST /api/print`
 * with `X-API-Key`. Hadir no longer lives here; it goes through the Go APM
 * facade (`POST /api/v1/apm/hadir`) via `AntrianApi.apmHadir`.
 */
import { buildPrintQueue, type KioskPrintQueue } from "@/shared/loket";
import type { PrintRequest } from "@/shared/schema";

export interface LoketResult {
  ok: boolean;
  skipped?: boolean;
}

export class LoketApiError extends Error {
  constructor(
    readonly code: string,
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "LoketApiError";
  }
}

export interface LoketConfig {
  /** Base URL of the print terminal API; no `/api/print` suffix. */
  printBaseUrl: string;
  /** Secret sent as `X-API-Key` to the print terminal. */
  apiKey: string;
  timeoutMs: number;
}

/**
 * Print command from the server-side patient log. The queue has already been
 * trimmed when it was recorded, so it is forwarded as-is.
 */
export interface StoredPrintRequest {
  kode: string;
  force?: boolean;
  queue: KioskPrintQueue;
}

export interface LoketApi {
  print(input: PrintRequest): Promise<LoketResult>;
  /** Reprint from the in-memory patient log; never trusts browser-supplied queue data. */
  printStored(input: StoredPrintRequest): Promise<LoketResult>;
}

type FetchLike = typeof fetch;

/**
 * Checks the unauthenticated terminal health endpoint. Any network error,
 * non-2xx status, or degraded payload means printing must be disabled.
 */
export async function isPrintBackendReady(
  cfg: Pick<LoketConfig, "printBaseUrl" | "timeoutMs">,
  fetchImpl: FetchLike = fetch,
): Promise<boolean> {
  if (cfg.printBaseUrl === "") return false;
  try {
    const response = await fetchImpl(`${cfg.printBaseUrl}/healthz`, {
      signal: AbortSignal.timeout(cfg.timeoutMs),
    });
    if (!response.ok) return false;
    const body = (await response.json()) as { status?: unknown; db?: unknown };
    return body.status === "ok" && body.db === "ok";
  } catch {
    return false;
  }
}

interface PrintErrorBody {
  error?: { code?: string; message?: string };
}

async function readPrintError(response: Response): Promise<PrintErrorBody["error"]> {
  try {
    const body = (await response.json()) as PrintErrorBody;
    return body.error ?? {};
  } catch {
    return {};
  }
}

/** Terminal transport/auth failures are BFF failures, not client input errors. */
function printErrorStatus(httpStatus: number): number {
  if (httpStatus === 404) return 404;
  if (httpStatus === 409) return 409;
  if (httpStatus >= 500 || httpStatus === 401 || httpStatus === 403) return 502;
  return 400;
}

export function createLoketApi(cfg: LoketConfig, fetchImpl: FetchLike = fetch): LoketApi {
  async function fetchWithTimeout(
    url: string,
    init: RequestInit,
    timeoutCode: string,
  ): Promise<Response> {
    try {
      return await fetchImpl(url, { ...init, signal: AbortSignal.timeout(cfg.timeoutMs) });
    } catch {
      throw new LoketApiError(
        timeoutCode,
        502,
        "Permintaan ke server eksternal gagal atau timeout",
      );
    }
  }

  async function send(
    kodeInput: string,
    force: boolean,
    queue: KioskPrintQueue | undefined,
  ): Promise<LoketResult> {
    if (cfg.printBaseUrl === "" || cfg.apiKey === "") {
      throw new LoketApiError(
        "PRINT_NOT_CONFIGURED",
        502,
        "URL print server (Pengaturan/PRINT_API_BASE_URL) atau PRINT_API_KEY belum diisi",
      );
    }

    const kode = kodeInput.trim();
    if (kode === "") {
      throw new LoketApiError("PRINT_INVALID", 400, "kode antrian wajib diisi");
    }

    const response = await fetchWithTimeout(
      `${cfg.printBaseUrl}/api/print`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-API-Key": cfg.apiKey,
        },
        body: JSON.stringify({
          kode,
          force,
          // The print server renders the card from this data, but its Go
          // decoder rejects unknown fields. Queue payloads are trimmed by the
          // caller (print) or already trimmed when stored in the patient log
          // (printStored).
          ...(queue ? { queue } : {}),
        }),
      },
      "PRINT_TIMEOUT",
    );

    // Duplicate guards are idempotent: the command is already recorded.
    if (response.status === 409) {
      const detail = await readPrintError(response);
      if (detail?.code === "ALREADY_REQUESTED" || detail?.code === "ALREADY_PRINTED") {
        return { ok: true };
      }
      throw new LoketApiError(
        detail?.code ?? "PRINT_NOT_ELIGIBLE",
        409,
        detail?.message ?? "Kode antrian tidak memenuhi syarat cetak",
      );
    }

    if (!response.ok) {
      const detail = await readPrintError(response);
      throw new LoketApiError(
        detail?.code ?? "PRINT_FAILED",
        printErrorStatus(response.status),
        detail?.message ?? `Terminal menolak perintah cetak (HTTP ${response.status})`,
      );
    }
    return { ok: true };
  }

  return {
    print(input: PrintRequest): Promise<LoketResult> {
      // The print server renders the card from the APM result, but its Go
      // decoder rejects unknown fields. Trim it down to the fields the kiosk's
      // QueueResult actually declares before sending.
      const queue = input.queue ? buildPrintQueue(input.queue) : undefined;
      return send(input.kode, input.force === true, queue);
    },
    printStored(input: StoredPrintRequest): Promise<LoketResult> {
      return send(input.kode, input.force === true, input.queue);
    },
  };
}

export function createDisabledLoketApi(): LoketApi {
  const skipped = async (): Promise<LoketResult> => ({ ok: true, skipped: true });
  return { print: skipped, printStored: skipped };
}
