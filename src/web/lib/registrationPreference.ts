/**
 * Akses localStorage untuk preferensi lokasi & petugas.
 *
 * Semua kegagalan storage (mode privat, kuota penuh, data rusak) dianggap
 * preferensi kosong: operator tetap bisa memakai default server.
 */
import {
  hasRegistrationPreference,
  parseRegistrationPreference,
  REGISTRATION_PREFERENCE_KEY,
  type RegistrationPreference,
  type RegistrationPreferenceField,
  withoutRegistrationPreference,
  withRegistrationPreference,
} from "@/shared/registrationPreference";

export interface PreferenceStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

function browserStorage(): PreferenceStorage | null {
  try {
    if (typeof window === "undefined") return null;
    return window.localStorage;
  } catch {
    return null;
  }
}

export function readRegistrationPreference(
  storage: PreferenceStorage | null = browserStorage(),
): RegistrationPreference {
  if (!storage) return {};
  try {
    return parseRegistrationPreference(storage.getItem(REGISTRATION_PREFERENCE_KEY));
  } catch {
    return {};
  }
}

export function rememberRegistrationPreference(
  field: RegistrationPreferenceField,
  value: string,
  storage: PreferenceStorage | null = browserStorage(),
): void {
  const id = value.trim();
  if (!id || !storage) return;
  const next = withRegistrationPreference(readRegistrationPreference(storage), field, id);
  try {
    storage.setItem(REGISTRATION_PREFERENCE_KEY, JSON.stringify(next));
  } catch {
    // Preferensi lokal opsional; jangan halangi alur pendaftaran.
  }
}

export function forgetRegistrationPreference(
  field: RegistrationPreferenceField,
  storage: PreferenceStorage | null = browserStorage(),
): void {
  if (!storage) return;
  const next = withoutRegistrationPreference(readRegistrationPreference(storage), field);
  try {
    if (hasRegistrationPreference(next)) {
      storage.setItem(REGISTRATION_PREFERENCE_KEY, JSON.stringify(next));
    } else {
      storage.removeItem(REGISTRATION_PREFERENCE_KEY);
    }
  } catch {
    // Sama seperti remember: storage gagal tidak boleh menghentikan operator.
  }
}
