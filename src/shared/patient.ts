/**
 * Tampilan identitas pasien untuk layar pendaftaran.
 *
 * `tanggal_lahir` dari server berbentuk `YYYY-MM-DD`; nilai kosong,
 * `0000-00-00`, atau format lain dianggap tidak diketahui.
 */

const BULAN = [
  "Januari",
  "Februari",
  "Maret",
  "April",
  "Mei",
  "Juni",
  "Juli",
  "Agustus",
  "September",
  "Oktober",
  "November",
  "Desember",
];

interface TanggalLahir {
  tahun: number;
  bulan: number;
  hari: number;
}

function parseTanggalLahir(value: string | undefined): TanggalLahir | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec((value ?? "").trim());
  if (!match) return null;

  const tahun = Number(match[1]);
  const bulan = Number(match[2]);
  const hari = Number(match[3]);
  // Tahun < 1900 bukan tanggal lahir yang masuk akal dan `new Date` menggeser
  // tahun 0-99 ke 1900-an.
  if (tahun < 1900 || bulan < 1 || bulan > 12 || hari < 1) return null;

  const date = new Date(tahun, bulan - 1, hari);
  if (date.getFullYear() !== tahun || date.getMonth() !== bulan - 1 || date.getDate() !== hari) {
    return null;
  }
  return { tahun, bulan, hari };
}

/** Usia dalam tahun penuh, atau `null` bila tanggal lahir tidak diketahui. */
export function hitungUsia(value: string | undefined, now: Date = new Date()): number | null {
  const lahir = parseTanggalLahir(value);
  if (!lahir) return null;

  let usia = now.getFullYear() - lahir.tahun;
  const belumUlangTahun =
    now.getMonth() + 1 < lahir.bulan ||
    (now.getMonth() + 1 === lahir.bulan && now.getDate() < lahir.hari);
  if (belumUlangTahun) usia -= 1;
  return usia >= 0 ? usia : null;
}

/** `1990-05-14` -> `14 Mei 1990 · 35 tahun`. */
export function formatTanggalLahirUsia(value: string | undefined, now: Date = new Date()): string {
  const lahir = parseTanggalLahir(value);
  if (!lahir) return "-";

  const tanggal = `${String(lahir.hari).padStart(2, "0")} ${BULAN[lahir.bulan - 1]} ${lahir.tahun}`;
  const usia = hitungUsia(value, now);
  return usia === null ? tanggal : `${tanggal} · ${usia} tahun`;
}
