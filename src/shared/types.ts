/**
 * Tipe milik client (bukan dari server). Lihat docs/conventions.md §1.1.
 */
import type { IdentifierType, ItemStatus, JobSource, JobState } from "./schema";

export type { IdentifierType, ItemStatus, JobSource, JobState };

/** Satu baris di tabel antrian. */
export interface QueueItem {
  id: string;
  jobId: string;
  seq: number;
  patient: { type: IdentifierType; value: string };
  /** nama pasien (isi setelah registrasi sukses) */
  patientName: string;
  poliId: string;
  doctorCode: string;
  /** poscheck id -> dikirim sebagai `poscheck_id` (docs/conventions.md §2.9) */
  poscheckId: string;
  /** nama lokasi - HANYA untuk tampilan; server mengambil nama dari `poschecks` */
  lokasi: string;
  /** worker id -> dikirim sebagai `petugas_id` (khusus mode registration) */
  tenaga: string;
  fallback: boolean;
  /** per-row print opt-in (batch only) */
  cetak: boolean;
  status: ItemStatus;
  queueCode: string;
  message: string;
  errorCode: string;
  sudah_terdaftar: boolean;
}

export interface Job {
  id: string;
  state: JobState;
  source: JobSource;
  createdAt: number;
  fallback: boolean;
}

export interface Settings {
  /** base URL server, mis. http://localhost:8080 */
  apiBaseUrl: string;
  /** base URL print server (simpus-antrian-touch), mis. http://localhost:8081 */
  printApiBaseUrl: string;
  /** poscheck id default - nama lokasi selalu diambil dari server */
  defaultPoscheckId: string;
  defaultTenaga: string;
}

/** Event yang di-push ke UI lewat SSE. */
export type JobEvent =
  | { type: "job"; jobId: string; state: JobState }
  | { type: "item"; jobId: string; item: QueueItem };

/** Baris baru yang akan dimasukkan ke tabel antrian. */
export interface NewItem {
  identifierType: IdentifierType;
  identifierValue: string;
  poliId: string;
  doctorCode: string;
  poscheckId: string;
  /** label lokasi untuk tabel; tidak dikirim ke server */
  lokasi: string;
  tenaga: string;
  fallback: boolean;
  cetak: boolean;
}

/** Pemetaan kolom Excel -> field item. */
export interface ExcelMapping {
  /**
   * Kolom identitas per jenis. Satu baris memakai kolom pertama yang terisi,
   * jadi satu file boleh memuat NIK, No. BPJS, dan No. RM sekaligus.
   */
  nik?: number;
  bpjs?: number;
  no_rm?: number;
  poli?: number;
  dokter?: number;
  lokasi?: number;
  tenaga?: number;
  cetak?: number;
}

export interface ExcelPreview {
  headers: string[];
  /** 10 baris pertama, hanya untuk pratinjau di UI */
  rows: string[][];
  /** seluruh baris data (tanpa header) - dipakai saat impor */
  body: string[][];
  mapping: ExcelMapping;
}
