import { describe, expect, test } from "bun:test";
import { formatTanggalLahirUsia, hitungUsia } from "@/shared/patient";

const NOW = new Date(2026, 5, 15); // 15 Juni 2026

describe("hitungUsia", () => {
  test("menghitung tahun penuh setelah ulang tahun", () => {
    expect(hitungUsia("1990-05-14", NOW)).toBe(36);
  });

  test("belum berkurang sebelum ulang tahun", () => {
    expect(hitungUsia("1990-06-16", NOW)).toBe(35);
    expect(hitungUsia("1990-06-15", NOW)).toBe(36);
    expect(hitungUsia("1990-06-14", NOW)).toBe(36);
  });

  test("tanggal kosong, rusak, dan masa depan tidak menghasilkan usia", () => {
    expect(hitungUsia(undefined, NOW)).toBeNull();
    expect(hitungUsia("", NOW)).toBeNull();
    expect(hitungUsia("0000-00-00", NOW)).toBeNull();
    expect(hitungUsia("14-05-1990", NOW)).toBeNull();
    expect(hitungUsia("1990-02-30", NOW)).toBeNull();
    expect(hitungUsia("2027-01-01", NOW)).toBeNull();
  });
});

describe("formatTanggalLahirUsia", () => {
  test("menampilkan tanggal Indonesia dan usia", () => {
    expect(formatTanggalLahirUsia("1974-05-05", NOW)).toBe("05 Mei 1974 · 52 tahun");
  });

  test("tanggal tidak diketahui menjadi tanda hubung", () => {
    expect(formatTanggalLahirUsia(undefined, NOW)).toBe("-");
    expect(formatTanggalLahirUsia("0000-00-00", NOW)).toBe("-");
  });
});
