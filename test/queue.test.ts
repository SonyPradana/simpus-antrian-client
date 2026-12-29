import { describe, expect, test } from "bun:test";
import { editActionFor } from "@/shared/queue";

describe("editActionFor", () => {
  test("baris menunggu tetap menunggu setelah edit", () => {
    expect(editActionFor({ status: "menunggu", fallback: false })).toBe("keep");
    expect(editActionFor({ status: "menunggu", fallback: true })).toBe("keep");
  });

  test("baris gagal tanpa fallback dikembalikan ke antrean", () => {
    expect(editActionFor({ status: "gagal", fallback: false })).toBe("requeue");
  });

  test("baris gagal dengan fallback tidak bisa diedit", () => {
    expect(editActionFor({ status: "gagal", fallback: true })).toBeNull();
  });

  test("baris berjalan dan sukses tidak bisa diedit", () => {
    expect(editActionFor({ status: "berjalan", fallback: false })).toBeNull();
    expect(editActionFor({ status: "sukses", fallback: false })).toBeNull();
  });
});
