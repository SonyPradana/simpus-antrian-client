/**
 * Aturan edit baris antrean batch.
 *
 * Edit hanya dipakai untuk menyiapkan data sebelum pengiriman:
 * - `menunggu`: baris belum dikirim, simpan edit tidak mengubah status.
 * - `gagal` tanpa fallback: nomor antrian belum terbit, jadi simpan edit
 *   mengembalikan baris ke `menunggu` supaya ikut dikirim saat tombol Kirim
 *   ditekan lagi.
 * - `gagal` dengan fallback aktif tidak diedit: fallback menerbitkan nomor
 *   sebagai pasien baru, sehingga datanya bukan lagi antrean yang belum terbit.
 */
import type { QueueItem } from "./types";

export type EditAction = "keep" | "requeue";

export function editActionFor(item: Pick<QueueItem, "status" | "fallback">): EditAction | null {
  if (item.status === "menunggu") return "keep";
  if (item.status === "gagal" && !item.fallback) return "requeue";
  return null;
}
