# Antrian — client

[![CI](https://github.com/sonypradana/simpus-antrian-client/actions/workflows/ci.yml/badge.svg)](https://github.com/sonypradana/simpus-antrian-client/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/sonypradana/simpus-antrian-client)](https://github.com/sonypradana/simpus-antrian-client/releases)

Patient registration UI + BFF (backend-for-frontend) for community health-center queueing. Runs fully **without** the server while mock mode is active.

> **Disclaimer.** This project is not affiliated with BPJS Kesehatan or any other institution. Do not commit real patient data. API keys and production configuration must only come from environment variables; they must never enter the repository.

## Prerequisites

| Requirement | Version |
|---|---|
| [Bun](https://bun.sh) | ≥ 1.4 |
| Node.js | only for `bunx shadcn` (optional) |
| Windows | only for building `antrian-client.exe` |

The server is optional — the app runs fully against mock data:
<https://github.com/SonyPradana/simpus-antrian-server>

## Running

```powershell
bun install
bun run dev      # http://localhost:5173  (hot reload, BFF :3000, uses .env)
```

To use the production build:

```powershell
bun run build    # vite build + compile antrian-client.exe
bun run start    # http://localhost:3000
```

## Mock mode vs real API

Mock is **not** a runtime toggle. It is decided by the BFF environment at
startup: `MOCK_API=1` serves fixture data, anything else (or unset) talks to
the real server. The default is `0`.

| Situation | How |
|---|---|
| local dev | `bun run dev` uses `.env`; set `MOCK_API=1` explicitly for fixtures |
| staging | edit `.env`, point `APM_BASE_URL` at the test server |
| production | `.env` next to the exe with the real `APM_API_KEY` |

One `.env` file only. Variables already set in the shell win over the file, so
`MOCK_API=1 bun run start` overrides it for a single run.

The header shows a **MOCK** badge only when mock is on, so an operator can
never mistake fixture data for real patients.

To use the real server: copy `.env.example` to `.env`, set `APM_API_KEY` and
`APM_BASE_URL`, then `bun run start`. Without a key, APM API requests are
rejected with `APM_NOT_CONFIGURED`.

All calls use the facade `/api/v1/apm/*` (see
[`docs/conventions.md`](docs/conventions.md)). Location names are not sent; the
client only sends `poscheck_id`.

Mock-mode simulation (identifier must be digits):

| Marker | Result |
|---|---|
| ends with `9` | patient not found (lookup `mode=new`, registration `404`) |
| contains `6666` | BPJS inactive (lookup `mode=existing_inactive` → new patient number) |
| contains `7777` | already registered today (treated as success) |
| contains `8888` | doctor quota exhausted (failed) |

## Features

- **Manual** — 3 steps: identity + location → doctor → confirmation. The lookup result decides whether the patient gets registered or only receives a queue number (new patient / inactive BPJS).
- **No-identity patient** — a dedicated checkbox to issue a number without lookup (mode `blank`, `petugas_id` not sent).
- **Batch input** — paste many identities (one per line), pick doctor/poli, reorder with drag, then send/pause/stop.
- **Batch Excel** — drop `.xlsx`, columns are auto-detected (NIK > BPJS > No. RM), mapping can be fixed manually.
- **Duplicates rejected** — the same identity + poli + doctor combination is never sent twice.
- **Log pasien hari ini** — daftar pasien yang berhasil terdaftar lewat aplikasi ini (Manual & Batch), dengan pencarian/filter, tombol **Hadir** untuk pasien yang kehadirannya belum pernah dikirim, dan tombol **Cetak Ulang** untuk kartu yang belum tercetak, terlewat, atau gagal. Log ini **hanya disimpan di memori BFF** (bukan SQLite/browser), berisi data cetak yang sudah dipangkas ke field kiosk plus `visit_id`, dan otomatis hilang saat aplikasi di-restart atau berganti hari. Cetak ulang dan Hadir hanya mengirim id log; data pasien diambil server dari memori. Setelah Hadir terkirim, tombolnya nonaktif ("Sudah Hadir") supaya tidak diklik dua kali; peringatan sinkronisasi PCare yang boleh diulang tetap bisa dikirim ulang.

The queue is stored in SQLite, so refreshing the browser does not clear it. The
today patient log is intentionally memory-only and is lost on restart.

## Environment

| Variable | Default | Purpose |
|---|---|---|
| `MOCK_API` | `0` | `1` = fixture data, `0` = real server |
| `PORT` | `3000` | BFF port |
| `ANTRIAN_DB` | `./data/antrian.db` | SQLite file |
| `APM_BASE_URL` | *(settings)* | server base URL; overrides Settings |
| `APM_API_KEY` | *(empty)* | APM API key (required when `MOCK_API=0`) |
| `AUTH_PASSWORD` | *(empty)* | enable login |
| `PRINT_API_BASE_URL` | *(settings)* | simpus-antrian-touch base URL; overrides Settings; empty in both disables Cetak |
| `PRINT_API_KEY` | *(empty)* | print server `X-API-Key` secret; BFF only |
| `PRINT_ENABLED` | `1` | global kill switch for both loket actions; `0` disables Cetak and Hadir |
| `PRINT_TIMEOUT_MS` | `5000` | timeout per print command |
| `HADIR_TIMEOUT_MS` | `50000` | Hadir timeout; must exceed the server's 45s route timeout |

Both base URLs can be tested from Pengaturan without saving first: the triangle
button probes `/healthz` on the URL currently typed. `APM_API_KEY` and
`PRINT_API_KEY` stay env-only and are never stored in SQLite or the browser.

Print posts JSON `{ kode, force, queue }` to the effective print server URL +
`/api/print` (env `PRINT_API_BASE_URL`, otherwise the value from Pengaturan);
the print server (the kiosk, `simpus-antrian-touch`) renders the card from
`queue`, but only the card fields are forwarded. The BFF trims the APM result
with `buildPrintQueue` because the kiosk's Go decoder rejects unknown fields
(`400 INVALID_REQUEST: unknown field ...`). It prints directly, with no database
and no printer flag.

Hadir goes through the BFF to the Go APM facade:
`POST ${APM_BASE_URL}/api/v1/apm/hadir` with `{ kode, visit_id? }`. The browser
only calls `POST /api/hadir`; the server resolves all PCare data from its own
database, so no patient or provider fields are sent. HTTP 200 means the local
attendance was written (or already existed) — a PCare failure (`failed`,
`unknown`, `skipped`) is shown as a warning with a retry option, never as a
failed Hadir request. Mock mode always disables both actions. Cetak Antrian and
Hadir & Sinkronisasi are manual buttons in Step 4; the Log page can also send
Hadir once for patients whose attendance was never submitted (Manual skipped
it, or the row came from Batch); `Simpan` only registers the patient. Batch
print is opt-in per row (checkbox or Excel `Cetak` column); Hadir is never
batched automatically.

`GET /api/health` also checks the effective print server URL + `/healthz`. If the print
server is unreachable or degraded, `printBackendReady` is `false` and only the
Cetak button is disabled. `hadirEnabled` needs a real (non-mock) run, `PRINT_ENABLED=1`,
and `APM_API_KEY`; it does not depend on the print backend. `Cetak Ulang` sends
`force: true`; print server `409 ALREADY_PRINTED` responses are treated as already
recorded, not as errors.

The print API contract is owned by the kiosk repo
(`simpus-antrian-touch/docs/api.md`); the client depends on that document, so
a future print relay can replace the direct connection by changing the print
server URL alone (env or Pengaturan).

Details: [`.env.example`](.env.example).

## Theme

Dark by default, manual toggle in the header. The choice is stored in `localStorage`.

## Structure & contribution

- [`docs/conventions.md`](docs/conventions.md) — folder map, code conventions, known traps.

## Commands

```powershell
bun test           # unit tests
bun run typecheck  # tsc --noEmit
bun run build:web  # UI bundle only
```

## License

MIT. See [`LICENSE`](LICENSE).