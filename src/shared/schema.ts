/**
 * Kontrak executable - terjemahan langsung `docs/conventions.md` Section 2.
 *
 * ATURAN: file ini adalah SATU-SATUNYA sumber kebenaran bentuk data dari server.
 * Kalau ada perubahan di sisi server, ubah di sini DAN di `docs/conventions.md`.
 * Jangan pernah hand-roll parsing response di tempat lain.
 *
 * Sejak 2026-10-30 kontrak utama adalah facade `/api/v1/apm/*`
 * (docs/conventions.md §2.9). Endpoint legacy tidak dipakai client lagi.
 */
import { z } from "zod";

/* ------------------------------------------------------------------ *
 * Response server (read-only, dibekukan - lihat docs/conventions.md §2)
 * ------------------------------------------------------------------ */

export const PoliSchema = z.object({
  id: z.string().brand<"PoliId">(),
  kode_antrian: z.string().default(""),
  unit_id: z.string().default(""),
  nama: z.string(),
  kode_bpjs: z.string().default(""),
  poli_sakit: z.boolean().default(false),
  prefix: z.string().default(""),
  kode_hfis: z.string().optional(),
  nama_unit: z.string().optional(),
  nama_unit_antrian: z.string().optional(),
  total_antrian: z.number().default(0),
});
export type Poli = z.infer<typeof PoliSchema>;

export const DoctorSchema = z.object({
  kode_dokter: z.string().brand<"DoctorCode">(),
  nama_dokter: z.string(),
  jam_praktek: z.string().default(""),
  kapasitas: z.number().default(0),
  kode_poli: z.string().default(""),
});
export type Doctor = z.infer<typeof DoctorSchema>;

export const PatientSchema = z.object({
  no_rm: z.string().default(""),
  nama: z.string().default(""),
  nama_kk: z.string().optional(),
  alamat: z.string().default(""),
  dusun: z.string().optional(),
  desa: z.string().optional(),
  tanggal_lahir: z.string().optional(),
  no_bpjs: z.string().optional(),
  nik: z.string().optional(),
  sex_id: z.string().optional(),
  work_id: z.string().optional(),
  orchard_id: z.string().optional(),
  village_id: z.string().optional(),
  typepatient_id: z.string().optional(),
  education_id: z.string().optional(),
  jenis_pasien: z.string().optional(),
  is_bpjs: z.boolean().default(false),
  gakin: z.boolean().default(false),
  bayar: z.boolean().default(false),
  prolanis: z.string().optional(),
  prb: z.string().optional(),
});
export type Patient = z.infer<typeof PatientSchema>;

export const BPJSStatusSchema = z.object({
  is_bpjs: z.boolean().default(false),
  no_kartu: z.string().optional(),
  sumber: z.string().default(""),
  terverifikasi: z.boolean().default(false),
  aktif: z.boolean().optional(),
  status: z.string().optional(),
  jenis_peserta: z.string().optional(),
  kelas: z.string().optional(),
  kode_provider: z.string().optional(),
  nama_provider: z.string().optional(),
  tgl_mulai_aktif: z.string().optional(),
  tgl_akhir_berlaku: z.string().optional(),
  pesan: z.string().optional(),
});
export type BPJSStatus = z.infer<typeof BPJSStatusSchema>;

export const QueueSchema = z.object({
  kode: z.string().default(""),
  no_urut_poli: z.number().default(0),
  no_urut: z.number().default(0),
  tanggal: z.string().default(""),
  waktu: z.string().optional(),
  poli: z.string().default(""),
  dokter: z.string().default(""),
  kode_dokter: z.string().default(""),
  menunggu_di_depan: z.number().default(0),
  sisa_kuota: z.number().default(0),
});
export type Queue = z.infer<typeof QueueSchema>;

export const RegistrationOptionSchema = z.object({
  id: z.string(),
  nama: z.string(),
});
export type RegistrationOption = z.infer<typeof RegistrationOptionSchema>;

/** `GET /api/v1/apm/poli` dan `GET /api/v1/apm/dokter` (docs/conventions.md §2.9). */
export const DoctorListSchema = z.object({
  poli: PoliSchema,
  dokter: z.array(DoctorSchema).default([]),
  otomatis: z.boolean().default(false),
  dipilih: DoctorSchema.optional(),
});
export type DoctorList = z.infer<typeof DoctorListSchema>;

/* ------------------------------------------------------------------ *
 * APM facade - kontrak utama (docs/conventions.md §2.9)
 * ------------------------------------------------------------------ */

export const APMLookupModeSchema = z.enum([
  "existing_active",
  "existing_inactive",
  "existing_bpjs_unknown",
  "new",
]);
export type APMLookupMode = z.infer<typeof APMLookupModeSchema>;

/**
 * `POST /api/v1/apm/lookup`.
 * `patient`/`bpjs` tidak ada saat `mode = "new"` - bukan error.
 */
export const APMLookupResultSchema = z.object({
  mode: APMLookupModeSchema,
  can_register: z.boolean().default(false),
  fallback: z.literal("blank").optional(),
  reason: z.string().optional(),
  patient: PatientSchema.optional(),
  bpjs: BPJSStatusSchema.optional(),
});
export type APMLookupResult = z.infer<typeof APMLookupResultSchema>;

export const APMOptionSelectionSchema = z.object({
  petugas_id: z.string().default(""),
  poscheck_id: z.string().default(""),
  lokasi: z.string().default(""),
});
export type APMOptionSelection = z.infer<typeof APMOptionSelectionSchema>;

/** `GET /api/v1/apm/options` - hanya petugas + poscheck + default server. */
export const APMOptionsSchema = z.object({
  petugas: z.array(RegistrationOptionSchema).default([]),
  poscheck: z.array(RegistrationOptionSchema).default([]),
  terpilih: APMOptionSelectionSchema,
});
export type APMOptions = z.infer<typeof APMOptionsSchema>;

export const APMQueueModeSchema = z.enum(["registration", "blank"]);
export type APMQueueMode = z.infer<typeof APMQueueModeSchema>;

/**
 * Body `POST /api/v1/apm/queue`.
 *
 * Tidak ada field `lokasi`: server selalu mengambil nama dari `poschecks`.
 * `petugas_id` hanya sah untuk mode `registration`.
 */
export const APMQueueBodySchema = z.object({
  mode: APMQueueModeSchema,
  nik: z.string().optional(),
  no_bpjs: z.string().optional(),
  no_rm: z.string().optional(),
  poli_id: z.string().min(1),
  kode_dokter: z.string().optional(),
  petugas_id: z.string().optional(),
  poscheck_id: z.string().optional(),
  dry_run: z.boolean().optional(),
  pcare: z.boolean().optional(),
});
export type APMQueueBody = z.infer<typeof APMQueueBodySchema>;

/**
 * Response `POST /api/v1/apm/queue` - satu bentuk untuk registration & blank.
 * `patient`/`bpjs` hanya ada untuk mode registration.
 */
export const APMQueueResultSchema = z.object({
  mode: APMQueueModeSchema,
  needs_registration: z.boolean().default(false),
  patient: PatientSchema.optional(),
  bpjs: BPJSStatusSchema.optional(),
  poli: PoliSchema,
  dokter: DoctorSchema,
  antrian: QueueSchema,
  petugas_id: z.string().optional(),
  poscheck_id: z.string().optional(),
  lokasi: z.string().optional(),
  visit_id: z.number().optional(),
  dry_run: z.boolean().default(false),
  sudah_terdaftar: z.boolean().optional(),
});
export type APMQueueResult = z.infer<typeof APMQueueResultSchema>;

/* ------------------------------------------------------------------ *
 * Loket actions: Cetak Antrian (print terminal) / Hadir (Go APM facade)
 * ------------------------------------------------------------------ */

/**
 * Body of `/api/print`. `kode` and `force` keep the old terminal contract;
 * `queue` carries the APM queue result from the browser. The BFF trims it with
 * `buildPrintQueue` before forwarding because the kiosk rejects unknown fields.
 */
export const PrintRequestSchema = z.object({
  kode: z.string().min(1),
  poli: z.string().default(""),
  force: z.boolean().optional(),
  queue: APMQueueResultSchema.optional(),
});
export type PrintRequest = z.infer<typeof PrintRequestSchema>;

/**
 * Body of `/api/hadir`. The BFF forwards `{ kode, visit_id }` to the Go APM
 * facade; the server resolves all PCare data from its own database, so no
 * patient or provider fields are sent from the browser.
 */
export const HadirRequestSchema = z.object({
  kode: z.string().min(1),
  visit_id: z.number().int().positive().optional(),
});
export type HadirRequest = z.infer<typeof HadirRequestSchema>;

/** Overall Hadir outcome. A PCare failure never changes this to an error. */
export const HadirStatusSchema = z.enum(["sent", "repaired", "already_present"]);
export type HadirStatus = z.infer<typeof HadirStatusSchema>;

/** PCare pendaftaran synchronization result, separate from the local write. */
export const HadirPCareStatusSchema = z.enum([
  "synced",
  "already_synced",
  "duplicate",
  "failed",
  "unknown",
  "skipped",
]);
export type HadirPCareStatus = z.infer<typeof HadirPCareStatusSchema>;

/**
 * Response `POST /api/v1/apm/hadir`. HTTP 200 means the local attendance was
 * written (or was already present); `pcare.status` and `warnings` only carry
 * follow-up detail.
 */
export const HadirResultSchema = z.object({
  status: HadirStatusSchema,
  local: z.object({
    updated: z.boolean(),
    kehadiran: z.string(),
  }),
  pcare: z.object({
    status: HadirPCareStatusSchema,
    attempts: z.number().int().default(0),
    message: z.string().optional(),
  }),
  warnings: z.array(z.string()).default([]),
  visit_id: z.number().optional(),
});
export type HadirResult = z.infer<typeof HadirResultSchema>;

/* ------------------------------------------------------------------ *
 * Log pasien hari ini - in-memory BFF, hilang saat restart / ganti hari
 * ------------------------------------------------------------------ */

export const PatientLogSourceSchema = z.enum(["manual", "batch"]);
export type PatientLogSource = z.infer<typeof PatientLogSourceSchema>;

export const PatientLogPrintStatusSchema = z.enum(["belum", "terkirim", "gagal", "terlewat"]);
export type PatientLogPrintStatus = z.infer<typeof PatientLogPrintStatusSchema>;

/**
 * Status kehadiran dari Log. `peringatan` berarti kehadiran lokal sudah
 * tersimpan tetapi PCare perlu perhatian; `hadirCanRetry` membedakan
 * peringatan yang boleh diulang (sinkronisasi gagal) dari yang final
 * (pasien sudah terdaftar di PCare).
 */
export const PatientLogHadirStatusSchema = z.enum(["belum", "terkirim", "peringatan", "gagal"]);
export type PatientLogHadirStatus = z.infer<typeof PatientLogHadirStatusSchema>;

/**
 * Ringkasan log yang dikirim ke browser. Data cetak lengkap (identitas,
 * alamat, BPJS, dll.) tetap disimpan di memori BFF dan tidak ikut di response.
 */
export const PatientLogEntrySchema = z.object({
  id: z.string(),
  createdAt: z.number(),
  source: PatientLogSourceSchema,
  mode: APMQueueModeSchema,
  patientName: z.string(),
  noRm: z.string(),
  queueCode: z.string(),
  poli: z.string(),
  doctor: z.string(),
  lokasi: z.string(),
  sudahTerdaftar: z.boolean(),
  printStatus: PatientLogPrintStatusSchema,
  printError: z.string(),
  lastPrintAt: z.number().nullable(),
  reprintCount: z.number().int().min(0),
  hadirStatus: PatientLogHadirStatusSchema,
  hadirMessage: z.string(),
  hadirCanRetry: z.boolean(),
  lastHadirAt: z.number().nullable(),
});
export type PatientLogEntry = z.infer<typeof PatientLogEntrySchema>;

export const PatientLogListSchema = z.object({
  date: z.string(),
  entries: z.array(PatientLogEntrySchema),
});
export type PatientLogList = z.infer<typeof PatientLogListSchema>;

export const ApiErrorSchema = z.object({
  error: z.object({
    code: z.string(),
    message: z.string(),
  }),
  data: z.unknown().optional(),
});
export type ApiErrorBody = z.infer<typeof ApiErrorSchema>;

/** Envelope sukses `{ data: ... }` - docs/conventions.md §2. */
export function envelope<T extends z.ZodType>(schema: T) {
  return z.object({ data: schema });
}

/* ------------------------------------------------------------------ *
 * Request body ke server (ditulis client)
 * ------------------------------------------------------------------ */

export const IdentifierTypeSchema = z.enum(["nik", "bpjs", "no_rm"]);
export type IdentifierType = z.infer<typeof IdentifierTypeSchema>;

export const PatientRefSchema = z.object({
  type: IdentifierTypeSchema,
  value: z.string().min(1, "isi identitas pasien"),
});
export type PatientRef = z.infer<typeof PatientRefSchema>;

/* ------------------------------------------------------------------ *
 * Enum domain (docs/conventions.md §1)
 * ------------------------------------------------------------------ */

export const ItemStatusSchema = z.enum(["menunggu", "berjalan", "sukses", "gagal"]);
export type ItemStatus = z.infer<typeof ItemStatusSchema>;

export const JobStateSchema = z.enum(["idle", "running", "paused", "stopped"]);
export type JobState = z.infer<typeof JobStateSchema>;

export const JobSourceSchema = z.enum(["input", "excel"]);
export type JobSource = z.infer<typeof JobSourceSchema>;
