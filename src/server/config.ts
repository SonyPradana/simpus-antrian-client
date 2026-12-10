/**
 * Konfigurasi runtime BFF.
 *
 * Semua nilai yang menentukan perilaku produksi dibaca dari environment,
 * bukan dari SQLite/browser. Tujuannya: operator di puskesmas tidak bisa
 * "tidak sengaja" menyalakan mock saat melayani pasien.
 *
 * Hanya satu file: `.env` di direktori kerja. Variabel yang sudah diset di
 * shell tidak ditimpa, jadi `MOCK_API=1 bun run dev` menang atas isi file.
 */
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

function loadEnvFile(file: string): void {
  if (!existsSync(file)) return;
  const text = readFileSync(file, "utf8");
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq === -1) continue;
    const key = line.slice(0, eq).trim();
    if (!key || process.env[key] !== undefined) continue;
    let value = line.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    process.env[key] = value;
  }
}

loadEnvFile(path.join(process.cwd(), ".env"));

function bool(raw: string | undefined, fallback: boolean): boolean {
  if (raw === undefined || raw.trim() === "") return fallback;
  const value = raw.trim().toLowerCase();
  return value === "1" || value === "true" || value === "yes" || value === "on";
}

/** Mock hanya aktif kalau diminta eksplisit lewat env. Default mati. */
export const MOCK_API = bool(process.env.MOCK_API, false);

export const PORT = Number(process.env.PORT ?? 3000);
export const DB_PATH = process.env.ANTRIAN_DB ?? path.join(process.cwd(), "data", "antrian.db");
export const DIST_DIR = path.join(process.cwd(), "dist");
export const APM_API_KEY = (process.env.APM_API_KEY ?? "").trim();
export const AUTH_PASSWORD = (process.env.AUTH_PASSWORD ?? "").trim();

/** Base URL server. Env menang atas nilai yang tersimpan di settings. */
export const APM_BASE_URL = (process.env.APM_BASE_URL ?? "").trim();

/* ------------------- external loket actions ------------------- */

/**
 * Base URL of the print terminal API, for example `http://localhost:8080`.
 * The BFF appends `/api/print` and `/healthz`. Env menang atas nilai yang
 * tersimpan di settings; kosong di keduanya menonaktifkan Cetak.
 */
export const PRINT_API_BASE_URL = (process.env.PRINT_API_BASE_URL ?? "").trim().replace(/\/+$/, "");

/** Secret sent as `X-API-Key` to the print terminal. BFF only. */
export const PRINT_API_KEY = (process.env.PRINT_API_KEY ?? "").trim();

/** Timeout for a single print command to the kiosk print server. */
export const PRINT_TIMEOUT_MS = Number(process.env.PRINT_TIMEOUT_MS ?? 5000);

/**
 * Timeout for the Hadir call to the Go APM facade. Must exceed the server's
 * 45s route timeout so the server can return its own error first.
 */
export const HADIR_TIMEOUT_MS = Number(process.env.HADIR_TIMEOUT_MS ?? 50000);

/**
 * Explicit kill switch for both loket actions. Each action still needs its own
 * configuration: print needs a base URL and key, Hadir needs an APM key.
 */
export const PRINT_ENABLED = bool(process.env.PRINT_ENABLED, true);
