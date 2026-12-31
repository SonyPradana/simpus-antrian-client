/**
 * Preferensi lokal lokasi pemeriksaan & petugas.
 *
 * Aturan murni (tanpa browser) supaya mudah diuji. Penyimpanan fisik ada di
 * `web/lib/registrationPreference.ts`.
 *
 * Urutan sumber nilai awal per field:
 * pilihan terakhir yang valid di browser -> override di Pengaturan -> default
 * server (`terpilih`). Lokasi tanpa sumber yang valid jatuh ke opsi pertama;
 * petugas tanpa sumber yang valid dibiarkan kosong.
 *
 * Pilihan lokal disimpan per field bersama waktu simpan dan kedaluwarsa setelah
 * 6 jam sejak field itu terakhir dipilih (bukan sliding saat dipakai).
 */
import type { APMOptions, RegistrationOption } from "./schema";
import type { Settings } from "./types";

export const REGISTRATION_PREFERENCE_KEY = "antrian-registration-preference";
export const REGISTRATION_PREFERENCE_TTL_MS = 6 * 60 * 60 * 1000;

export interface RegistrationSelection {
  poscheckId?: string;
  tenaga?: string;
}

export interface RegistrationPreferenceEntry {
  id: string;
  savedAt: number;
}

export interface StoredRegistrationPreference {
  poscheckId?: RegistrationPreferenceEntry;
  tenaga?: RegistrationPreferenceEntry;
}

export type RegistrationPreferenceField = keyof StoredRegistrationPreference;

export interface RegistrationDefaults {
  poscheckId: string;
  tenaga: string;
}

function cleanId(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const id = value.trim();
  return id === "" ? undefined : id;
}

function cleanEntry(value: unknown): RegistrationPreferenceEntry | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const record = value as Record<string, unknown>;
  const id = cleanId(record.id);
  const savedAt = record.savedAt;
  if (!id || typeof savedAt !== "number" || !Number.isFinite(savedAt) || savedAt < 0) {
    return undefined;
  }
  return { id, savedAt };
}

export function parseRegistrationPreference(raw: string | null): StoredRegistrationPreference {
  if (!raw) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return {};
    const record = parsed as Record<string, unknown>;
    const poscheckId = cleanEntry(record.poscheckId);
    const tenaga = cleanEntry(record.tenaga);
    return {
      ...(poscheckId ? { poscheckId } : {}),
      ...(tenaga ? { tenaga } : {}),
    };
  } catch {
    return {};
  }
}

function isFresh(entry: RegistrationPreferenceEntry | undefined, now: number, ttlMs: number) {
  if (!entry) return false;
  const age = now - entry.savedAt;
  return age >= 0 && age < ttlMs;
}

export function pruneRegistrationPreference(
  preference: StoredRegistrationPreference,
  now: number = Date.now(),
  ttlMs: number = REGISTRATION_PREFERENCE_TTL_MS,
): StoredRegistrationPreference {
  const poscheckId = isFresh(preference.poscheckId, now, ttlMs) ? preference.poscheckId : undefined;
  const tenaga = isFresh(preference.tenaga, now, ttlMs) ? preference.tenaga : undefined;
  return {
    ...(poscheckId ? { poscheckId } : {}),
    ...(tenaga ? { tenaga } : {}),
  };
}

export function selectionFromPreference(
  preference: StoredRegistrationPreference,
): RegistrationSelection {
  return {
    ...(preference.poscheckId ? { poscheckId: preference.poscheckId.id } : {}),
    ...(preference.tenaga ? { tenaga: preference.tenaga.id } : {}),
  };
}

export function activeRegistrationSelection(
  preference: StoredRegistrationPreference,
  now: number = Date.now(),
  ttlMs: number = REGISTRATION_PREFERENCE_TTL_MS,
): RegistrationSelection {
  return selectionFromPreference(pruneRegistrationPreference(preference, now, ttlMs));
}

export function withRegistrationPreference(
  current: StoredRegistrationPreference,
  field: RegistrationPreferenceField,
  value: string,
  savedAt: number = Date.now(),
): StoredRegistrationPreference {
  const id = cleanId(value);
  if (!id || !Number.isFinite(savedAt) || savedAt < 0) return { ...current };
  const entry = { id, savedAt };
  if (field === "poscheckId") return { ...current, poscheckId: entry };
  return { ...current, tenaga: entry };
}

export function withoutRegistrationPreference(
  current: StoredRegistrationPreference,
  field: RegistrationPreferenceField,
): StoredRegistrationPreference {
  const next = { ...current };
  delete next[field];
  return next;
}

export function hasRegistrationPreference(preference: StoredRegistrationPreference): boolean {
  return Boolean(preference.poscheckId || preference.tenaga);
}

function pickKnown(
  items: readonly RegistrationOption[],
  candidates: ReadonlyArray<string | undefined>,
): string | undefined {
  for (const candidate of candidates) {
    const id = cleanId(candidate);
    if (id && items.some((item) => item.id === id)) return id;
  }
  return undefined;
}

export function resolveRegistrationDefaults(
  options: Pick<APMOptions, "petugas" | "poscheck" | "terpilih">,
  settings: Pick<Settings, "defaultPoscheckId" | "defaultTenaga"> | null,
  selection: RegistrationSelection = {},
): RegistrationDefaults {
  const poscheckId =
    pickKnown(options.poscheck, [
      selection.poscheckId,
      settings?.defaultPoscheckId,
      options.terpilih.poscheck_id,
    ]) ??
    cleanId(options.poscheck[0]?.id) ??
    "";
  const tenaga =
    pickKnown(options.petugas, [
      selection.tenaga,
      settings?.defaultTenaga,
      options.terpilih.petugas_id,
    ]) ?? "";

  return { poscheckId, tenaga };
}
