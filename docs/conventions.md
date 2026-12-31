# Conventions — client

Contribution guide and code map for this repo.

## 1. Stack

| Area | Choice |
|---|---|
| Runtime / package manager | Bun 1.4 |
| BFF | Elysia 1.4 + `@elysiajs/static` |
| UI | React 19 + Vite 8 + TypeScript 7 (strict) |
| Styling | Tailwind v4 + shadcn/ui (preset `radix-nova`) |
| Theme | `next-themes`, manual, dark default |
| Drag-drop table | `@dnd-kit/sortable` |
| Excel | `read-excel-file/browser` |
| Validation | zod (contract) + `t` Elysia (route body) |
| Storage | `bun:sqlite` |

## 2. Folder map

```
src/
  server/      BFF: db, antrian (HTTP client), loket (external actions), mock,
               batch, patientLog (in-memory today log), auth, index (route)
  shared/      shared by server + web + tests; includes loket.ts (pure rules)
  web/         React
    pages/     Manual, Batch, Log
    components/ app components (not shadcn)
    lib/       api client, format
  components/ui/  shadcn — do NOT edit manually
  lib/utils.ts    `cn` from `cn` package (used by shadcn)
test/          unit tests (`*.test.ts`)
docs/          conventions.md
```

**Where to put new code:**

| Kind of code | Location |
|---|---|
| API data shapes | `src/shared/schema.ts` — the only place |
| Client-owned types (Job, QueueItem, Settings) | `src/shared/types.ts` |
| Pure testable logic (excel, dedupe, identifier, loket validation/payload) | `src/shared/*.ts` |
| Routes / DB access / executor | `src/server/*.ts` |
| Page components | `src/web/pages/` |
| Reusable components | `src/web/components/` |
| HTTP calls from browser to BFF | `src/web/lib/api.ts` |

Do not put business logic inside React components. If a rule can be tested
without React (validation, dedupe, parsing), put it in `shared/` and write a
test for it.

## 3. Data flow

```
UI (web/) -> /api/* (BFF Elysia) -> AntrianApi -> server
                                    \-> mock (MOCK_API=1)
                                    \-> LoketApi -> external queue app
```

The browser **never** calls the server directly. Everything goes through the
BFF so that: no CORS is needed, the API key does not leak, and batch status can
be stored in SQLite.

`AntrianApi` (`src/server/antrian.ts`) is the interface; it has two
implementations: `createAntrianApi()` (HTTP to `/api/v1/apm/*`) and
`createMockApi()` (fixture). To add a Go endpoint, add a method to the
interface **and** both implementations.

APM rules that apply (server contract §2.9):

- Every request needs an `x-api-key` header. The key only comes from the BFF
  env var `APM_API_KEY`; never store it in SQLite, settings, or the browser.
- Location names are **not** sent. Send `poscheck_id`; the server resolves the
  name from the `poschecks` table. A `lokasi` field in the body is rejected
  (`400 INVALID_INPUT`).
- `POST /apm/queue` has two modes: `registration` (identifier + `petugas_id`)
  and `blank` (no identifier and no `petugas_id`).
- `POST /apm/lookup` always returns 200; the mode decision is in
  `mode`/`can_register`. Use `actionForLookup` in `src/shared/mode.ts`, do not
  guess.
- Lookup uses `pcare=false`; registration uses `pcare=true`.

### Preferensi lokasi & petugas

- Manual and Batch share the last operator choices in browser
  `localStorage` under `antrian-registration-preference`. Each `poscheckId` /
  `tenaga` field stores `{ id, savedAt }` (IDs only, never patient data).
- A field expires 6 hours after it was last selected (fixed TTL, not sliding):
  age `>= 6h` is ignored and pruned. Expiry is evaluated when the preference is
  read (page opens or mode switch); an already open form is not reset
  mid-session. Selecting one field refreshes only that field. Legacy entries
  without `savedAt` are ignored.
- Initial values are resolved per field: valid local choice -> valid override
  saved in Pengaturan -> server `options.terpilih` -> first poscheck option
  (petugas stays empty). Stale IDs that no longer exist in the server lists are
  ignored.
- Selecting one dropdown only remembers that field. Saving a changed override
  in Pengaturan (or returning it to "Ikuti default server") clears the
  remembered local choice for that field so the new default takes effect.
- Pengaturan never persists the server default as an override on its own; the
  server default is shown as information and remains the fallback.

### External loket actions

`LoketApi` (`src/server/loket.ts`) is print-only and talks to the kiosk from the
BFF. `src/shared/loket.ts` holds the pure print queue sanitizer shared with the
browser; `src/shared/hadir.ts` holds the pure Hadir result mapper.

- Print posts `{"kode":"B001","force":false,"queue":{...}}` plus `X-API-Key` to
  `${PRINT_API_BASE_URL}/api/print`. The legacy form endpoint was removed; the
  print server (the kiosk, `simpus-antrian-touch`) renders the card from
  `queue` and prints it directly, with no database and no
  `printer = 'medium'` flag. `buildPrintQueue` (`src/shared/loket.ts`) trims
  the APM result to the fields the kiosk's `QueueResult` declares before the
  request is sent. The kiosk uses Go's `DisallowUnknownFields`, so forwarding
  the full APM result fails with `400 INVALID_REQUEST: unknown field ...`.
  `force: true` is used only by `Cetak Ulang`. `409 ALREADY_PRINTED` is an
  idempotent success. HTTP 200 only means the command
  was accepted; it is not proof that paper was printed.
- The print API contract is owned by the kiosk repo:
  `simpus-antrian-touch/docs/api.md`. The client depends on that document, not
  on the kiosk's internals — a future print relay must implement the same
  contract, so the client keeps working by changing `PRINT_API_BASE_URL`
  alone. Contract changes must be additive (new optional fields, new error
  codes); top-level unknown fields are stripped by zod, and `buildPrintQueue`
  keeps the queue within the kiosk's strict decoder. Unknown codes fall back to
  a generic message.
- Both print and Hadir are operator actions, never automatic: print starts from
  the Manual Step 4 / Log buttons and per-row Batch opt-in; Hadir starts from
  Manual Step 4 or the Log page. `Simpan` (`POST /api/queue`) never triggers
  either action. Neither action claims that paper was printed or that BPJS was
  updated.
- Hadir goes through the BFF to the Go APM facade:
  `POST {APM_BASE_URL}/api/v1/apm/hadir` with `{"kode":"A001","visit_id":123}`
  and `x-api-key`. `visit_id` is optional; when supplied the server returns
  `404 VISIT_NOT_FOUND` if it does not match a visit. The server resolves all
  PCare data from its own database, so the browser never sends patient or
  provider fields, and there is no session hydration, redirect following, or
  body-text classification.
- Hadir HTTP 200 means the local attendance was written, or was already
  present. `status` is `sent | repaired | already_present`. `pcare.status` is
  `synced | already_synced | duplicate | failed | unknown | skipped`. A PCare
  failure never turns the request into an error: the UI shows a warning and
  keeps the button enabled for `failed`, `unknown`, and `skipped` so the
  operator can repair the sync. `describeHadirResult` (`src/shared/hadir.ts`)
  owns that mapping; raw `warnings` are logged for support, never shown in the
  UI.
- Hadir retries `HADIR_BUSY` only. A timeout or lost response is ambiguous and
  is never retried automatically; the endpoint is idempotent, so the operator
  may click again. `HADIR_TIMEOUT_MS` (default `50000`) must exceed the
  server's 45s route timeout so the server can return its own error first.
  `AbortSignal.timeout` becomes `AntrianApiError("HADIR_TIMEOUT", 504)`.
  `POST /api/hadir` also updates the latest log entry with the same queue code,
  so a Hadir click from Manual Step 4 is reflected on the Log page.
- `GET /api/health` checks the effective print server URL + `/healthz`. When the print
  server is unavailable, `printBackendReady` is `false` and only Cetak is
  disabled. `hadirEnabled` depends on `APM_API_KEY` (`PRINT_ENABLED &&
  !MOCK_API && APM_API_KEY !== ""`), not on the print backend.
- `POST /api/server/health` and `POST /api/print/health` probe the URL typed in
  Pengaturan (before saving). They accept only `http://`/`https://` and do not
  persist anything.
- Batch jobs may print per row when the row is opted in and print is
  configured. Hadir is never part of a batch. A print failure keeps the
  registration status successful and appends a note to `message`.
- Batch rows can be edited from the table before `Kirim`. A failed row whose
  per-row fallback is off is requeued to `menunggu` on save because no number
  was issued; failed rows with fallback on, running rows, and successful rows
  are not editable. The edit dialog only updates the local item and never calls
  the queue API itself — the operator still sends with `Kirim`.

### Log pasien hari ini

`src/server/patientLog.ts` stores today's successful registrations **in BFF
process memory only** — never SQLite, files, `localStorage`, or `sessionStorage`.
The log is cleared on restart, on local calendar-day change (not UTC midnight),
and is capped at 2,000 entries so memory cannot grow without bound.

- Recorded: every successful registration from Manual (`POST /api/queue`) and
  Batch (`BatchExecutor`, including `ALREADY_REGISTERED` and blank fallback),
  before the print action runs. Failed registrations are not logged.
- Stored: only `buildPrintQueue(queue)` (`KioskPrintQueue`) plus summary
  metadata. `GET /api/log` returns summaries only (no NIK/BPJS/address or raw
  queue payload); the full print payload stays on the server.
- `POST /api/log/:id/reprint` takes only the log id. The BFF loads the stored
  queue and calls the kiosk with `force: true` via `LoketApi.printStored`; the
  browser never supplies queue data for a reprint. Duplicate concurrent reprints
  of the same entry return `409 REPRINT_IN_PROGRESS`.
- Print states are `belum | terkirim | gagal | terlewat`. Manual `/api/print`
  updates the latest entry with the same queue code; batch printing updates the
  entry by id. `terkirim` means the print command was accepted (same HTTP 200
  caveat as above), not proof that paper came out. A successful log reprint
  increments `reprintCount`.
- Hadir states are `belum | terkirim | peringatan | gagal`, with
  `hadirCanRetry` reserved for `peringatan` from a PCare sync failure.
  `terkirim` and non-retryable `peringatan` are final: the Log button is
  disabled and the reprint route returns `409 HADIR_ALREADY_SENT` if a stale
  browser tries again. `gagal` and retryable `peringatan` may be retried.
  `visit_id` is stored in memory for Hadir and is never sent to the browser.
- `POST /api/log/:id/hadir` takes only the log id; the BFF loads the stored
  `kode` + `visit_id` and calls the APM facade. It returns the updated summary,
  or `409 HADIR_IN_PROGRESS` while the same entry is already being sent.
- All log routes sit behind the same auth middleware as the rest of the BFF.
  When print is not configured, reprint returns `503 PRINT_NOT_CONFIGURED`;
  when Hadir is disabled, `503 HADIR_DISABLED`. The Log page disables the
  affected buttons and shows one alert listing the reasons.

### Environment

`src/server/config.ts` reads `.env` from the working directory and never
overrides a variable that is already set in the shell.

| Variable | Default | Meaning |
|---|---|---|
| `MOCK_API` | `0` | `1` = fixture, `0` = real server |
| `APM_BASE_URL` | settings | overrides the Settings base URL |
| `APM_API_KEY` | *(empty)* | APM facade key, BFF only |
| `AUTH_PASSWORD` | *(empty)* | enables login |
| `PRINT_API_BASE_URL` | settings | print server (kiosk) base URL; overrides Settings; empty in both disables Cetak |
| `PRINT_API_KEY` | *(empty)* | print server API key, BFF only |
| `PRINT_ENABLED` | `1` | global kill switch for both loket actions; `0` disables Cetak and Hadir |
| `PRINT_TIMEOUT_MS` | `5000` | timeout per print command |
| `HADIR_TIMEOUT_MS` | `50000` | Hadir timeout; must exceed the server's 45s route timeout |

The effective gates are `PRINT_ENABLED && !MOCK_API`, then a non-empty print
server URL (`PRINT_API_BASE_URL`, otherwise the Settings value) with
`PRINT_API_KEY !== ""` for Cetak, and `APM_API_KEY !== ""` for Hadir.
Mock is **not** part of `Settings` and is not editable from the UI; it is
decided at process start. Mock mode always disables external loket actions.

## 4. Adding a shadcn component

```powershell
bunx shadcn@latest add <name>
```

- Do **not** use `--bun`; the CLI needs Node.
- `bunx` often exits with code 1 in PowerShell even on success; verify via the
  files that appear in `src/components/ui/`.
- Do not edit files in `components/ui/`; wrap them in `web/components/` when
  special behavior is needed.

## 5. Adding a BFF route

Follow the pattern in `src/server/index.ts`:

1. Validate the body with a `t` schema as the second argument
   (`{ body: SomeSchema }`).
2. Reply `{ data }` on success, `{ error: { code, message } }` on failure.
3. Forward the HTTP status from the server via the `errorStatus(error)` helper.
4. Do not throw to Elysia for domain errors — return the envelope.

## 6. Theme

- Default **dark**, manual toggle in the header (`ThemeToggle`), no "follow
  system" option. The choice is stored in `localStorage` under
  `antrian-theme`.
- `next-themes` puts `.dark` on `<html>`; that matches `@custom-variant dark`
  in `src/index.css`.
- Do not hardcode colors. Use tokens (`bg-background`,
  `text-muted-foreground`, `border-border`, `text-destructive`, etc.). For
  status colors, see `StatusBadge` as an example of the light/dark pair.

## 7. Tests

- `bun test`, files `test/*.test.ts`, import via the `@/` alias.
- Required tests: Excel parser, identity normalization, dedupe, batch executor,
  loket payload/validation/HTTP classification. Not required: presentational
  components.
- Tests must be able to **fail** when business rules change. Do not test that a
  function "does not throw error".

## 8. Known traps

| Symptom | Cause / fix |
|---|---|
| `bun add` exit code 1 | PowerShell treats stderr as error. Check `package.json`, not exit code. |
| `bunx shadcn --bun` fails | Run without `--bun`. |
| `Option 'baseUrl' has been removed` | TypeScript 7; use `paths` only. |
| `read-excel-file` has no root export | Import `read-excel-file/browser`. |
| `cookie.set()` is not a function | Elysia 1.4: `cookie` is read-only; use `set.headers["Set-Cookie"]`. |
| `t.Boolean` error | Must be `t.Boolean()` (called). |
| Toast does not follow theme | `ThemeProvider` must be above `Toaster` (`main.tsx`). |
| NIK broken from Excel | `normalizeIdentifier` rejects scientific notation / wrong length. |
| `400 INVALID_INPUT` on queue | Body contains `lokasi` (or identifier in `blank` mode). Send `poscheck_id` only. |
| `400 INVALID_REQUEST: unknown field` from print server | The queue contains a field the kiosk does not decode. Send it through `buildPrintQueue`; only add fields the kiosk's `QueueResult` declares. |
| Cetak enabled but every print fails | `/healthz` only probes the process, not the queue contract or printer. Check the print server error code and `/api/print` response. |
| `503 APM_NOT_CONFIGURED` | `APM_API_KEY` not set in BFF, or `MOCK_API=0` without key. |
| `503 HADIR_DISABLED` | `PRINT_ENABLED=0`, `MOCK_API=1`, or `APM_API_KEY` empty; Hadir needs the APM key. |
| `503 HADIR_BUSY` after retries | Another Hadir request holds the per-code lock; wait and click again. |
| `409 HADIR_ALREADY_SENT` from `/api/log/:id/hadir` | That log entry is already final; the Log page normally disables the button. Refresh the log. |
| `409 HADIR_IN_PROGRESS` from `/api/log/:id/hadir` | The same log entry is still being sent; wait for the first request to finish. |
| `504 HADIR_TIMEOUT` | The Go call exceeded `HADIR_TIMEOUT_MS`. Check attendance before retrying; do not raise the timeout above the server's route limit. |
| All APM requests rejected 401 | `x-api-key` header wrong/empty; key must not go in settings/browser. |
| `SQLITE_CANTOPEN` when running exe | `data/` folder missing. Since v0.1.0 `Store` creates it automatically. |