/**
 * BFF (backend-for-frontend) - Bun/Elysia.
 *
 * Tugas server ini:
 *  1. menjadi proxy ke server (server tidak diekspos ke browser)
 *  2. menyimpan antrian batch di SQLite (bertahan saat browser refresh)
 *  3. menjalankan batch executor (sequential) + push status via SSE
 *  4. menyajikan UI hasil build Vite
 */
import { existsSync } from "node:fs";
import { staticPlugin } from "@elysiajs/static";
import { Elysia, t } from "elysia";
import { z } from "zod";
import {
  AntrianApiError,
  createAntrianApi,
  isServerBackendReady,
  type AntrianApi,
} from "./antrian";
import { SESSION_COOKIE, createSessionStore, type SessionStore } from "./auth";
import { BatchExecutor, JobControl, JobEvents } from "./batch";
import {
  APM_API_KEY,
  APM_BASE_URL,
  DB_PATH,
  DIST_DIR,
  HADIR_TIMEOUT_MS,
  MOCK_API,
  PORT,
  PRINT_API_BASE_URL,
  PRINT_API_KEY,
  PRINT_ENABLED,
  PRINT_TIMEOUT_MS,
} from "./config";
import { Store } from "./db";
import {
  createDisabledLoketApi,
  createLoketApi,
  isPrintBackendReady,
  LoketApiError,
  type LoketApi,
} from "./loket";
import { createMockApi } from "./mock";
import { PatientLog } from "./patientLog";
import { hadirLogFailure, hadirLogOutcome, isPatientLogHadirLocked } from "@/shared/hadir";
import {
  APMQueueBodySchema,
  HadirRequestSchema,
  PrintRequestSchema,
} from "@/shared/schema";
import type { Job, QueueItem } from "@/shared/types";
import { editActionFor } from "@/shared/queue";

const CACHE_TTL = {
  poli: 10 * 60_000,
  dokter: 5 * 60_000,
  options: 10 * 60_000,
} as const;

const store = new Store(DB_PATH);
const events = new JobEvents();
const sessions: SessionStore = createSessionStore(store);
/** Log pasien hari ini sengaja hanya di memori: hilang saat restart / ganti hari. */
const patientLog = new PatientLog();
/** Cegah dua permintaan cetak ulang untuk entri log yang sama berjalan bersamaan. */
const reprintingLogIds = new Set<string>();
/** Cegah Hadir ganda untuk entri log yang sama selama request masih berjalan. */
const hadirLogIds = new Set<string>();

/* ----------------------- external loket actions ----------------------- */

/** Mock codes never reach either external app. */
const loketAktif = PRINT_ENABLED && !MOCK_API;
/** Hadir goes through the Go APM facade, so it only needs the APM key. */
const hadirEnabled = loketAktif && APM_API_KEY !== "";

/** Env wins over the value saved in Settings, same as the server base URL. */
function getPrintBaseUrl(): string {
  return (PRINT_API_BASE_URL || store.getSettings().printApiBaseUrl).trim().replace(/\/+$/, "");
}

function printConfigured(): boolean {
  return loketAktif && getPrintBaseUrl() !== "" && PRINT_API_KEY !== "";
}

function getLoketApi(): LoketApi {
  const baseUrl = getPrintBaseUrl();
  if (!loketAktif || baseUrl === "" || PRINT_API_KEY === "") return createDisabledLoketApi();
  return createLoketApi({
    printBaseUrl: baseUrl,
    apiKey: PRINT_API_KEY,
    timeoutMs: PRINT_TIMEOUT_MS,
  });
}

/** Only Cetak depends on the print terminal; Hadir uses the Go APM facade. */
async function printBackendReady(): Promise<boolean> {
  if (!printConfigured()) return false;
  return isPrintBackendReady({
    printBaseUrl: getPrintBaseUrl(),
    timeoutMs: PRINT_TIMEOUT_MS,
  });
}

/* --------------------------- api resolution --------------------------- */

let apiCache: { key: string; api: AntrianApi } | null = null;

/** Env wins over the value saved in Settings. */
function getApiBaseUrl(): string {
  return (APM_BASE_URL || store.getSettings().apiBaseUrl).trim().replace(/\/+$/, "");
}

/**
 * API aktif ditentukan environment, bukan settings di browser/SQLite.
 * `MOCK_API=1` -> fixture lokal; selain itu -> HTTP ke server.
 *
 * Key APM hanya dibaca dari env BFF; tidak pernah dikirim ke browser.
 */
function getApi(): AntrianApi {
  const baseUrl = getApiBaseUrl();
  const key = `${MOCK_API ? "mock" : "http"}:${baseUrl}:${APM_API_KEY ? "key" : "nokey"}`;
  if (!apiCache || apiCache.key !== key) {
    apiCache = {
      key,
      api: MOCK_API
        ? createMockApi()
        : createAntrianApi(baseUrl, APM_API_KEY, { hadirTimeoutMs: HADIR_TIMEOUT_MS }),
    };
    store.clearCache();
  }
  return apiCache.api;
}

async function cached<T>(key: string, ttl: number, load: () => Promise<T>): Promise<T> {
  const hit = store.getCache<T>(key);
  if (hit) return hit;
  const value = await load();
  store.setCache(key, value, ttl);
  return value;
}

/* ------------------------------- helpers ------------------------------ */

function toItemPayload(item: QueueItem) {
  return {
    id: item.id,
    jobId: item.jobId,
    seq: item.seq,
    patient: item.patient,
    patientName: item.patientName,
    poliId: item.poliId,
    doctorCode: item.doctorCode,
    poscheckId: item.poscheckId,
    lokasi: item.lokasi,
    tenaga: item.tenaga,
    fallback: item.fallback,
    cetak: item.cetak,
    status: item.status,
    queueCode: item.queueCode,
    message: item.message,
    errorCode: item.errorCode,
    sudah_terdaftar: item.sudah_terdaftar,
  };
}

function errorPayload(error: unknown) {
  if (error instanceof AntrianApiError) {
    return { code: error.code, message: error.message };
  }
  return {
    code: "INTERNAL_ERROR",
    message: error instanceof Error ? error.message : String(error),
  };
}

/** Teruskan status HTTP dari server supaya BFF tidak salah kode. */
function errorStatus(error: unknown): number {
  if (error instanceof AntrianApiError) return error.status;
  return 500;
}

/** Only http/https URLs may be probed from the settings dialog. */
function isValidHttpUrl(raw: string): boolean {
  try {
    const url = new URL(raw);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}

/** Loket actions have their own codes and do not inherit server errors. */
function loketError(error: unknown) {
  if (error instanceof LoketApiError) {
    return { status: error.status, code: error.code, message: error.message };
  }
  return {
    status: 502,
    code: "LOKET_FAILED",
    message: error instanceof Error ? error.message : "aksi loket gagal",
  };
}

/* -------------------------------- jobs -------------------------------- */

const controls = new Map<string, JobControl>();
const running = new Map<string, Promise<void>>();

const ItemInput = t.Object({
  identifierType: t.Union([t.Literal("nik"), t.Literal("bpjs"), t.Literal("no_rm")]),
  identifierValue: t.String({ minLength: 1 }),
  poliId: t.Optional(t.String()),
  doctorCode: t.Optional(t.String()),
  poscheckId: t.Optional(t.String()),
  lokasi: t.Optional(t.String()),
  tenaga: t.Optional(t.String()),
  fallback: t.Optional(t.Boolean()),
  cetak: t.Optional(t.Boolean()),
});

const CreateJobBody = t.Object({
  source: t.Union([t.Literal("input"), t.Literal("excel")]),
  fallback: t.Optional(t.Boolean()),
  items: t.Array(ItemInput),
});

const AppendItemsBody = t.Object({
  items: t.Array(ItemInput),
});

/** Edit satu baris: poli wajib, field lain mengikuti bentuk item baru. */
const UpdateItemBody = t.Object({
  identifierType: t.Union([t.Literal("nik"), t.Literal("bpjs"), t.Literal("no_rm")]),
  identifierValue: t.String({ minLength: 1 }),
  poliId: t.String({ minLength: 1 }),
  doctorCode: t.Optional(t.String()),
  poscheckId: t.Optional(t.String()),
  lokasi: t.Optional(t.String()),
  tenaga: t.Optional(t.String()),
  fallback: t.Optional(t.Boolean()),
  cetak: t.Optional(t.Boolean()),
});

const ReorderBody = t.Object({
  ids: t.Array(t.String()),
});

const app = new Elysia()
  .onError(({ code, error }) => {
    if (code === "VALIDATION") return;
    console.error("[antrian]", error);
  })

  /* ------------------------------ auth -------------------------------- */

  .derive(async ({ cookie }) => {
    const raw = cookie[SESSION_COOKIE];
    const token = raw === undefined ? undefined : String(raw.value ?? "");
    return { session: sessions.read(token) };
  })

  .onBeforeHandle(({ session, status }) => {
    if (!sessions.enabled) return;
    if (!session) {
      return status(401, { error: { code: "UNAUTHORIZED", message: "belum masuk" } });
    }
  })

  .post("/api/auth/login", async ({ body, set, status }) => {
    const parsed = z.object({ password: z.string() }).safeParse(body);
    if (!parsed.success) {
      return status(400, { error: { code: "INVALID_INPUT", message: "password wajib diisi" } });
    }
    const result = sessions.login(parsed.data.password);
    if (!result) {
      return status(401, { error: { code: "UNAUTHORIZED", message: "password salah" } });
    }
    set.headers["Set-Cookie"] =
      `${SESSION_COOKIE}=${result.token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${8 * 60 * 60}`;
    return { data: { user: result.session.user } };
  })

  .post("/api/auth/logout", ({ set }) => {
    set.headers["Set-Cookie"] = `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`;
    return { data: { ok: true } };
  })

  /* ----------------------------- health ------------------------------- */

  .get("/api/health", async () => {
    const ready = await printBackendReady();
    return {
      data: {
        status: "ok",
        mock: MOCK_API,
        apmConfigured: APM_API_KEY !== "",
        printBackendReady: ready,
        printEnabled: printConfigured() && ready,
        hadirEnabled,
      },
    };
  })

  /* --------------------------- data proxies --------------------------- */

  .get("/api/poli", async ({ status }) => {
    try {
      const poli = await cached("poli", CACHE_TTL.poli, () => getApi().listPoli());
      return { data: poli };
    } catch (error) {
      return status(errorStatus(error), { error: errorPayload(error) });
    }
  })

  .get("/api/dokter", async ({ query, status }) => {
    try {
      const poliId = query.poli_id ?? "";
      const result = await cached(`dokter:${poliId}`, CACHE_TTL.dokter, () =>
        getApi().listDoctors(poliId),
      );
      return { data: result };
    } catch (error) {
      return status(errorStatus(error), { error: errorPayload(error) });
    }
  })

  .get("/api/options", async ({ status }) => {
    try {
      const options = await cached("options", CACHE_TTL.options, () => getApi().apmOptions());
      return { data: options };
    } catch (error) {
      return status(errorStatus(error), { error: errorPayload(error) });
    }
  })

  /* --------------------------- queue (APM) ---------------------------- */

  .post("/api/queue", async ({ body, status }) => {
    const parsed = APMQueueBodySchema.safeParse(body);
    if (!parsed.success) {
      return status(400, {
        error: { code: "INVALID_INPUT", message: "data antrian tidak lengkap" },
      });
    }
    try {
      const result = await getApi().apmQueue(parsed.data);
      // Simpan sebelum operator sempat menekan Cetak: kalau cetak gagal atau
      // terlewat, data tetap ada di log untuk dicetak ulang.
      patientLog.record({ source: "manual", queue: result });
      return { data: result };
    } catch (error) {
      return status(errorStatus(error), { error: errorPayload(error) });
    }
  })

  /* ----------------------- external loket actions ----------------------- */

  .post("/api/print", async ({ body, status }) => {
    const parsed = PrintRequestSchema.safeParse(body);
    if (!parsed.success) {
      return status(400, {
        error: { code: "INVALID_INPUT", message: "kode antrian wajib diisi" },
      });
    }
    try {
      const result = await getLoketApi().print(parsed.data);
      if (result.skipped) {
        patientLog.markLatestByCode(parsed.data.kode, "terlewat");
      } else if (result.ok) {
        patientLog.markLatestByCode(parsed.data.kode, "terkirim");
      } else {
        patientLog.markLatestByCode(parsed.data.kode, "gagal", "Gagal mengirim perintah cetak");
      }
      return { data: result };
    } catch (error) {
      const failure = loketError(error);
      // Cetak manual yang gagal tetap tercatat sebagai gagal kirim, bukan hilang.
      patientLog.markLatestByCode(parsed.data.kode, "gagal", failure.message);
      return status(failure.status, {
        error: { code: failure.code, message: failure.message },
      });
    }
  })

  .post("/api/print/health", async ({ body, status }) => {
    const parsed = z.object({ baseUrl: z.string().optional() }).safeParse(body ?? {});
    if (!parsed.success) {
      return status(400, { error: { code: "INVALID_INPUT", message: "URL tidak valid" } });
    }

    const input = (parsed.data.baseUrl ?? "").trim().replace(/\/+$/, "");
    const baseUrl = input || getPrintBaseUrl();
    if (baseUrl === "") {
      return status(400, {
        error: { code: "PRINT_NOT_CONFIGURED", message: "URL print server belum diisi" },
      });
    }
    if (!isValidHttpUrl(baseUrl)) {
      return status(400, {
        error: {
          code: "PRINT_URL_INVALID",
          message: "URL print server harus memakai http:// atau https://",
        },
      });
    }

    const ready = await isPrintBackendReady({
      printBaseUrl: baseUrl,
      timeoutMs: PRINT_TIMEOUT_MS,
    });
    return { data: { ok: ready, baseUrl } };
  })

  .post("/api/server/health", async ({ body, status }) => {
    const parsed = z.object({ baseUrl: z.string().optional() }).safeParse(body ?? {});
    if (!parsed.success) {
      return status(400, { error: { code: "INVALID_INPUT", message: "URL tidak valid" } });
    }

    const input = (parsed.data.baseUrl ?? "").trim().replace(/\/+$/, "");
    const baseUrl = input || getApiBaseUrl();
    if (baseUrl === "") {
      return status(400, {
        error: { code: "SERVER_NOT_CONFIGURED", message: "URL server belum diisi" },
      });
    }
    if (!isValidHttpUrl(baseUrl)) {
      return status(400, {
        error: {
          code: "SERVER_URL_INVALID",
          message: "URL server harus memakai http:// atau https://",
        },
      });
    }

    const ready = await isServerBackendReady(baseUrl);
    return { data: { ok: ready, baseUrl } };
  })

  .post("/api/hadir", async ({ body, status }) => {
    if (!hadirEnabled) {
      return status(503, {
        error: { code: "HADIR_DISABLED", message: "aksi hadir dinonaktifkan" },
      });
    }
    const parsed = HadirRequestSchema.safeParse(body);
    if (!parsed.success) {
      return status(400, {
        error: { code: "INVALID_INPUT", message: "data kehadiran tidak lengkap" },
      });
    }
    try {
      const result = await getApi().apmHadir(parsed.data);
      // Hadir manual dari Step 4 juga memperbarui log, jadi tombol di halaman
      // Log tidak menawarkan aksi yang sudah diklik.
      patientLog.markLatestHadirByCode(parsed.data.kode, hadirLogOutcome(result));
      return { data: result };
    } catch (error) {
      const payload = errorPayload(error);
      // Kehadiran yang gagal dikirim tetap terlihat di log supaya bisa diulang.
      patientLog.markLatestHadirByCode(parsed.data.kode, hadirLogFailure(payload.message));
      return status(errorStatus(error), { error: payload });
    }
  })

  .get("/api/lookup", async ({ query, status }) => {
    const parsed = z
      .object({
        type: z.enum(["nik", "bpjs", "no_rm"]),
        value: z.string().min(1),
      })
      .safeParse({ type: query.type, value: query.value });
    if (!parsed.success) {
      return status(400, { error: { code: "INVALID_INPUT", message: "identitas tidak valid" } });
    }
    try {
      // Lookup tidak memverifikasi PCare (cepat); registrasi yang memverifikasi.
      const result = await getApi().apmLookup(parsed.data, false);
      return { data: result };
    } catch (error) {
      return status(errorStatus(error), { error: errorPayload(error) });
    }
  })

  /* --------------------- log pasien hari ini (memori) ------------------ */

  .get("/api/log", ({ set }) => {
    set.headers["Cache-Control"] = "no-store";
    return { data: patientLog.list() };
  })

  .post("/api/log/:id/reprint", async ({ params, status }) => {
    if (!printConfigured()) {
      return status(503, {
        error: { code: "PRINT_NOT_CONFIGURED", message: "Percetakan belum dikonfigurasi" },
      });
    }

    // Browser hanya mengirim id. Data pasien untuk dicetak selalu diambil dari
    // log di memori server, bukan dari body request yang bisa dimanipulasi.
    const entry = patientLog.getForReprint(params.id);
    if (!entry) {
      return status(404, {
        error: {
          code: "LOG_NOT_FOUND",
          message: "Log pasien tidak ditemukan atau sudah berganti hari",
        },
      });
    }
    if (reprintingLogIds.has(entry.id)) {
      return status(409, {
        error: { code: "REPRINT_IN_PROGRESS", message: "Cetak ulang sedang diproses" },
      });
    }

    reprintingLogIds.add(entry.id);
    try {
      const result = await getLoketApi().printStored({
        kode: entry.queue.antrian.kode,
        force: true,
        queue: entry.queue,
      });
      const outcome = result.skipped ? "terlewat" : result.ok ? "terkirim" : "gagal";
      const updated = patientLog.markPrint(
        entry.id,
        outcome,
        outcome === "gagal" ? "Gagal mengirim perintah cetak ulang" : "",
        { reprint: true },
      );
      if (!updated) {
        return status(404, {
          error: { code: "LOG_NOT_FOUND", message: "Log pasien sudah berganti hari" },
        });
      }
      return { data: updated };
    } catch (error) {
      const failure = loketError(error);
      patientLog.markPrint(entry.id, "gagal", failure.message);
      return status(failure.status, {
        error: { code: failure.code, message: failure.message },
      });
    } finally {
      reprintingLogIds.delete(entry.id);
    }
  })

  .post("/api/log/:id/hadir", async ({ params, status }) => {
    if (!hadirEnabled) {
      return status(503, {
        error: { code: "HADIR_DISABLED", message: "aksi hadir dinonaktifkan" },
      });
    }

    // Sama seperti cetak ulang: browser hanya mengirim id, kode dan visit_id
    // diambil dari log di memori server.
    const entry = patientLog.getForHadir(params.id);
    if (!entry) {
      return status(404, {
        error: {
          code: "LOG_NOT_FOUND",
          message: "Log pasien tidak ditemukan atau sudah berganti hari",
        },
      });
    }
    if (isPatientLogHadirLocked(entry)) {
      return status(409, {
        error: {
          code: "HADIR_ALREADY_SENT",
          message: "Kehadiran sudah dikirim. Jangan klik ulang.",
        },
      });
    }
    if (hadirLogIds.has(entry.id)) {
      return status(409, {
        error: { code: "HADIR_IN_PROGRESS", message: "Kehadiran sedang diproses" },
      });
    }

    hadirLogIds.add(entry.id);
    try {
      const result = await getApi().apmHadir({
        kode: entry.kode,
        ...(entry.visitId === null ? {} : { visit_id: entry.visitId }),
      });
      const updated = patientLog.markHadir(entry.id, hadirLogOutcome(result));
      if (!updated) {
        return status(404, {
          error: { code: "LOG_NOT_FOUND", message: "Log pasien sudah berganti hari" },
        });
      }
      return { data: updated };
    } catch (error) {
      const payload = errorPayload(error);
      patientLog.markHadir(entry.id, hadirLogFailure(payload.message));
      return status(errorStatus(error), { error: payload });
    } finally {
      hadirLogIds.delete(entry.id);
    }
  })

  /* ----------------------------- settings ----------------------------- */

  .get("/api/settings", () => ({ data: store.getSettings() }))

  .put("/api/settings", async ({ body, status }) => {
    const parsed = z
      .object({
        apiBaseUrl: z.string().optional(),
        printApiBaseUrl: z.string().optional(),
        defaultPoscheckId: z.string().optional(),
        defaultTenaga: z.string().optional(),
      })
      .safeParse(body);
    if (!parsed.success) {
      return status(400, { error: { code: "INVALID_INPUT", message: "setting tidak valid" } });
    }
    const next = store.setSettings(parsed.data);
    store.clearCache();
    return { data: next };
  })

  /* -------------------------------- jobs ------------------------------ */

  .get("/api/jobs", () => ({ data: store.listJobs() }))

  .post("/api/jobs", ({ body, status }) => {
    const jobId = crypto.randomUUID();
    const job = store.createJob(jobId, body.source, body.fallback ?? false);

    const items: QueueItem[] = body.items.map((item, index) => ({
      id: crypto.randomUUID(),
      jobId,
      seq: index,
      patient: { type: item.identifierType, value: item.identifierValue },
      patientName: "",
      poliId: item.poliId ?? "",
      doctorCode: item.doctorCode ?? "",
      poscheckId: item.poscheckId ?? "",
      lokasi: item.lokasi ?? "",
      tenaga: item.tenaga ?? "",
      fallback: item.fallback ?? body.fallback ?? false,
      cetak: item.cetak ?? false,
      status: "menunggu",
      queueCode: "",
      message: "",
      errorCode: "",
      sudah_terdaftar: false,
    }));

    store.insertItems(items);
    return status(201, { data: { job, items: items.map(toItemPayload) } });
  }, { body: CreateJobBody })

  .post("/api/jobs/:id/items", ({ params, body, status }) => {
    const job = store.getJob(params.id);
    if (!job) {
      return status(404, { error: { code: "NOT_FOUND", message: "job tidak ditemukan" } });
    }
    const existing = store.listItems(params.id);
    const items: QueueItem[] = body.items.map((item, index) => ({
      id: crypto.randomUUID(),
      jobId: params.id,
      seq: existing.length + index,
      patient: { type: item.identifierType, value: item.identifierValue },
      patientName: "",
      poliId: item.poliId ?? "",
      doctorCode: item.doctorCode ?? "",
      poscheckId: item.poscheckId ?? "",
      lokasi: item.lokasi ?? "",
      tenaga: item.tenaga ?? "",
      fallback: item.fallback ?? job.fallback ?? false,
      cetak: item.cetak ?? false,
      status: "menunggu",
      queueCode: "",
      message: "",
      errorCode: "",
      sudah_terdaftar: false,
    }));
    store.insertItems(items);
    return { data: store.listItems(params.id).map(toItemPayload) };
  }, { body: AppendItemsBody })

  .patch("/api/jobs/:id/items/:itemId", ({ params, body, status }) => {
    const job = store.getJob(params.id);
    if (!job) {
      return status(404, { error: { code: "NOT_FOUND", message: "job tidak ditemukan" } });
    }
    // Executor memuat daftar item sekali saat mulai; edit di tengah jalan tidak
    // akan ikut terkirim dan bisa membuat status tidak sinkron.
    if (running.has(params.id) || job.state === "running" || job.state === "paused") {
      return status(409, {
        error: { code: "JOB_RUNNING", message: "job sedang berjalan" },
      });
    }

    const item = store.getItem(params.itemId);
    if (!item || item.jobId !== params.id) {
      return status(404, {
        error: { code: "NOT_FOUND", message: "baris antrian tidak ditemukan" },
      });
    }

    const action = editActionFor(item);
    if (action === null) {
      return status(409, {
        error: {
          code: "ITEM_NOT_EDITABLE",
          message: "baris ini tidak bisa diedit",
        },
      });
    }

    // Baris gagal tanpa fallback belum menerbitkan nomor, jadi simpan edit
    // mengembalikannya ke antrean. Form edit sendiri tidak mengirim apa pun.
    const requeue = action === "requeue";
    const updated = store.updateItem(item.id, {
      patient: { type: body.identifierType, value: body.identifierValue },
      poliId: body.poliId,
      doctorCode: body.doctorCode ?? "",
      poscheckId: body.poscheckId ?? "",
      lokasi: body.lokasi ?? "",
      tenaga: body.tenaga ?? "",
      fallback: body.fallback ?? item.fallback,
      cetak: body.cetak ?? item.cetak,
      ...(requeue
        ? {
            status: "menunggu" as const,
            queueCode: "",
            message: "",
            errorCode: "",
            patientName: "",
            sudah_terdaftar: false,
          }
        : {}),
    });
    if (!updated) {
      return status(404, {
        error: { code: "NOT_FOUND", message: "baris antrian tidak ditemukan" },
      });
    }

    events.publish({ type: "item", jobId: params.id, item: updated });
    return { data: toItemPayload(updated) };
  }, { body: UpdateItemBody })

  .get("/api/jobs/:id", ({ params, status }) => {    const job = store.getJob(params.id);
    if (!job) {
      return status(404, { error: { code: "NOT_FOUND", message: "job tidak ditemukan" } });
    }
    return { data: { job, items: store.listItems(params.id).map(toItemPayload) } };
  })

  .delete("/api/jobs/:id", ({ params }) => {
    store.deleteJob(params.id);
    controls.get(params.id)?.stop();
    return { data: { ok: true } };
  })

  .post("/api/jobs/:id/reorder", ({ params, body, status }) => {
    const job = store.getJob(params.id);
    if (!job) {
      return status(404, { error: { code: "NOT_FOUND", message: "job tidak ditemukan" } });
    }
    store.reorderItems(params.id, body.ids);
    return { data: store.listItems(params.id).map(toItemPayload) };
  }, { body: ReorderBody })

  .post("/api/jobs/:id/start", ({ params, status }) => {
    const job = store.getJob(params.id);
    if (!job) {
      return status(404, { error: { code: "NOT_FOUND", message: "job tidak ditemukan" } });
    }
    if (running.has(params.id)) {
      return status(409, { error: { code: "ALREADY_RUNNING", message: "job sedang berjalan" } });
    }

    const control = new JobControl();
    controls.set(params.id, control);

    const executor = new BatchExecutor(store, getApi(), events, {
      // Registrasi selalu verifikasi BPJS supaya "Nama Faskes" terisi.
      pcare: true,
      // Hadir is never batched; print is opt-in per row.
      print: printConfigured() ? (input) => getLoketApi().print(input) : undefined,
      log: patientLog,
    });

    const promise = executor.run(params.id, control).finally(() => {
      running.delete(params.id);
      controls.delete(params.id);
    });
    running.set(params.id, promise);

    return { data: { ok: true } };
  })

  .post("/api/jobs/:id/pause", ({ params }) => {
    controls.get(params.id)?.pause();
    store.setJobState(params.id, "paused");
    events.publish({ type: "job", jobId: params.id, state: "paused" });
    return { data: { ok: true } };
  })

  .post("/api/jobs/:id/resume", ({ params }) => {
    controls.get(params.id)?.resume();
    store.setJobState(params.id, "running");
    events.publish({ type: "job", jobId: params.id, state: "running" });
    return { data: { ok: true } };
  })

  .post("/api/jobs/:id/stop", ({ params }) => {
    controls.get(params.id)?.stop();
    store.setJobState(params.id, "stopped");
    events.publish({ type: "job", jobId: params.id, state: "stopped" });
    return { data: { ok: true } };
  })

  /* -------------------------------- SSE ------------------------------- */

  .get("/api/jobs/:id/stream", ({ params }) => {
    const encoder = new TextEncoder();
    let cleanup: (() => void) | null = null;

    return new Response(
      new ReadableStream({
        start(controller) {
          const write = (chunk: string) => {
            try {
              controller.enqueue(encoder.encode(chunk));
            } catch {
              // stream sudah tertutup
            }
          };

          // snapshot awal
          write(
            `data: ${JSON.stringify({ type: "items", items: store.listItems(params.id) })}\n\n`,
          );

          const unsubscribe = events.subscribe(params.id, (event) => {
            write(`data: ${JSON.stringify(event)}\n\n`);
          });

          const heartbeat = setInterval(() => write(": ping\n\n"), 15_000);

          cleanup = () => {
            clearInterval(heartbeat);
            unsubscribe();
            try {
              controller.close();
            } catch {
              // sudah tertutup
            }
          };
        },
        // release resource saat client disconnect (docs/conventions.md §8)
        cancel() {
          cleanup?.();
        },
      }),
      {
        headers: {
          "Content-Type": "text/event-stream",
          "Cache-Control": "no-cache",
          Connection: "keep-alive",
        },
      },
    );
  });

/* ------------------------------- static ------------------------------- */

if (existsSync(DIST_DIR)) {
  app.use(await staticPlugin({ assets: DIST_DIR, prefix: "/" }));
} else {
  app.get("/", () => ({
    message: "UI belum di-build. Jalankan `bun run build:web` atau `bunx vite` untuk dev.",
  }));
}

app.listen(PORT);

console.log(`[antrian] BFF listen :${PORT}`);
console.log(`[antrian] db         ${DB_PATH}`);
console.log(
  `[antrian] api        ${MOCK_API ? "MOCK (tidak menyentuh server)" : getApiBaseUrl()}`,
);
if (!MOCK_API && APM_API_KEY === "") {
  console.warn("[antrian] APM_API_KEY kosong - facade /api/v1/apm/* akan menolak request");
}
console.log(`[antrian] print       ${printConfigured() ? getPrintBaseUrl() : "disabled"}`);
console.log(
  `[antrian] hadir       ${
    hadirEnabled ? `${getApiBaseUrl()}/api/v1/apm/hadir` : "disabled"
  }`,
);

export type { Job };
