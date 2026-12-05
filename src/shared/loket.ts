/**
 * Pure logic for external loket actions (Cetak Antrian and Hadir).
 *
 * Shared by the BFF and the browser. There is no I/O here so the rules can be
 * tested without a network. The endpoint facts are verified externally.
 */
import type { APMQueueResult } from "@/shared/schema";

/** `unit` must be exactly this; other values are accepted but do not print. */
export const LOKET_UNIT = "Pendaftaran";

/** Default unit id; also used as the key for the session data unit mapping. */
export const LOKET_UNIT_ID = "99";

/** Session hydration uses a data unit derived from the configured unit id. */
export function dataUnitFor(unitId: string): string {
  const mapping: Record<string, string> = {
    "99": "Pendaftaran_1",
    "96": "Pendaftaran_2",
    "88": "Pendaftaran_3",
  };
  return mapping[unitId.trim()] ?? "Pendaftaran_1";
}

export interface LoketPayloadConfig {
  unitId: string;
}

/** Only these four fields are sent to the external endpoint. */
export function buildLoketPayload(
  input: { kode: string; poli?: string },
  cfg: LoketPayloadConfig,
): URLSearchParams {
  const kode = (input.kode ?? "").trim();
  if (kode === "") throw new Error("queue code is required");

  const params = new URLSearchParams();
  params.set("kode", kode);
  params.set("unit", LOKET_UNIT);
  params.set("poli", input.poli ?? "");
  params.set("unitId", cfg.unitId || LOKET_UNIT_ID);
  return params;
}

/**
 * The subset of the APM queue result that the kiosk print server decodes.
 *
 * The kiosk (`simpus-antrian-touch`) uses Go's `DisallowUnknownFields`, so one
 * extra field rejects the whole print request with `400 INVALID_REQUEST`.
 * The full APM result is intentionally not forwarded: send only what the card
 * renderer reads. Keep this list in sync with `simpus-antrian-touch/api.go`
 * and `docs/api.md`.
 */
export interface KioskPrintQueue {
  mode: APMQueueResult["mode"];
  patient?: {
    no_rm: string;
    nama: string;
    alamat: string;
    desa?: string;
    tanggal_lahir?: string;
    no_bpjs?: string;
    nik?: string;
    is_bpjs: boolean;
  };
  bpjs?: {
    is_bpjs: boolean;
    no_kartu?: string;
    sumber: string;
    terverifikasi: boolean;
    aktif?: boolean;
    status?: string;
    jenis_peserta?: string;
    kelas?: string;
    nama_provider?: string;
    pesan?: string;
  };
  poli: {
    id: string;
    nama: string;
    prefix: string;
  };
  dokter: {
    kode_dokter: string;
    nama_dokter: string;
    jam_praktek: string;
    kapasitas: number;
  };
  antrian: {
    kode: string;
    no_urut_poli: number;
    tanggal: string;
    waktu?: string;
    poli: string;
    dokter: string;
    menunggu_di_depan: number;
    sisa_kuota: number;
  };
  lokasi: string;
  dry_run: boolean;
  sudah_terdaftar: boolean;
}

/** Strips APM fields the kiosk's strict JSON decoder would reject. */
export function buildPrintQueue(queue: APMQueueResult): KioskPrintQueue {
  return {
    mode: queue.mode,
    ...(queue.patient
      ? {
          patient: {
            no_rm: queue.patient.no_rm,
            nama: queue.patient.nama,
            alamat: queue.patient.alamat,
            desa: queue.patient.desa,
            tanggal_lahir: queue.patient.tanggal_lahir,
            no_bpjs: queue.patient.no_bpjs,
            nik: queue.patient.nik,
            is_bpjs: queue.patient.is_bpjs,
          },
        }
      : {}),
    ...(queue.bpjs
      ? {
          bpjs: {
            is_bpjs: queue.bpjs.is_bpjs,
            no_kartu: queue.bpjs.no_kartu,
            sumber: queue.bpjs.sumber,
            terverifikasi: queue.bpjs.terverifikasi,
            aktif: queue.bpjs.aktif,
            status: queue.bpjs.status,
            jenis_peserta: queue.bpjs.jenis_peserta,
            kelas: queue.bpjs.kelas,
            nama_provider: queue.bpjs.nama_provider,
            pesan: queue.bpjs.pesan,
          },
        }
      : {}),
    poli: {
      id: queue.poli.id,
      nama: queue.poli.nama,
      prefix: queue.poli.prefix,
    },
    dokter: {
      kode_dokter: queue.dokter.kode_dokter,
      nama_dokter: queue.dokter.nama_dokter,
      jam_praktek: queue.dokter.jam_praktek,
      kapasitas: queue.dokter.kapasitas,
    },
    antrian: {
      kode: queue.antrian.kode,
      no_urut_poli: queue.antrian.no_urut_poli,
      tanggal: queue.antrian.tanggal,
      waktu: queue.antrian.waktu,
      poli: queue.antrian.poli,
      dokter: queue.antrian.dokter,
      menunggu_di_depan: queue.antrian.menunggu_di_depan,
      sisa_kuota: queue.antrian.sisa_kuota,
    },
    lokasi: queue.lokasi ?? "",
    dry_run: queue.dry_run,
    sudah_terdaftar: queue.sudah_terdaftar ?? false,
  };
}

export type HadirValidation =
  | { ok: true }
  | {
      ok: false;
      code: "NO_KARTU_KOSONG" | "FASKES_KOSONG" | "FASKES_TIDAK_SESUAI";
      message: string;
    };

/**
 * Mirrors the validation of the external `.getdatasatu` button.
 * The BFF treats this as authoritative; the UI only mirrors it to disable the
 * button. The Indonesian messages are exact strings from the external app.
 */
export function validateHadir(input: {
  noKartu?: string;
  namaProvider?: string;
}): HadirValidation {
  const noKartu = (input.noKartu ?? "").trim();
  if (noKartu === "") {
    return {
      ok: false,
      code: "NO_KARTU_KOSONG",
      message: "Nomor BPJS Kosong. Pasien tidak memiliki nomor BPJS. Tidak bisa klik Hadir.",
    };
  }

  const namaProvider = (input.namaProvider ?? "").trim();
  if (namaProvider === "") {
    return {
      ok: false,
      code: "FASKES_KOSONG",
      message:
        "Nama Faskes Kosong. Nama Faskes Pasien Kosong atau Pasien daftar dari simpus. Tidak bisa klik Hadir. Silahkan Lakukan Sinkronisasi dari SIMPUS J-CARE",
    };
  }
  if (namaProvider === "lbl_namaprovider" || namaProvider === "Tidak Ada") {
    return {
      ok: false,
      code: "FASKES_TIDAK_SESUAI",
      message:
        "Nama Faskes Pasien Tidak Sesuai dan periksa settingan bridging pada APM Touch. Tidak bisa klik Hadir.",
    };
  }

  return { ok: true };
}
