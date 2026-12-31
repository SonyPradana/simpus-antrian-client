import { Loader2, Play, Settings2 } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import type { APMOptionSelection, RegistrationOption } from "@/shared/schema";
import type { Settings } from "@/shared/types";
import { api } from "@/web/lib/api";
import { forgetRegistrationPreference } from "@/web/lib/registrationPreference";

const SERVER_DEFAULT = "__server__";

export function SettingsDialog() {
  const [open, setOpen] = useState(false);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [petugas, setPetugas] = useState<RegistrationOption[]>([]);
  const [poscheck, setPoscheck] = useState<RegistrationOption[]>([]);
  const [serverDefault, setServerDefault] = useState<APMOptionSelection | null>(null);
  const persistedDefaults = useRef<{ poscheckId: string; tenaga: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [testing, setTesting] = useState<"server" | "print" | null>(null);

  const load = useCallback(async () => {
    const current = await api.getSettings();
    setSettings(current);
    persistedDefaults.current = {
      poscheckId: current.defaultPoscheckId,
      tenaga: current.defaultTenaga,
    };
    try {
      const options = await api.options();
      setPetugas(options.petugas);
      setPoscheck(options.poscheck);
      setServerDefault(options.terpilih);
    } catch {
      // options gagal (mis. server belum hidup) - settings tetap bisa disimpan
      setPetugas([]);
      setPoscheck([]);
      setServerDefault(null);
    }
  }, []);

  useEffect(() => {
    if (open) void load();
  }, [open, load]);

  const patch = (next: Partial<Settings>) =>
    setSettings((prev) => (prev ? { ...prev, ...next } : prev));

  const save = async () => {
    if (!settings) return;
    setBusy(true);
    try {
      await api.saveSettings(settings);
      const persisted = persistedDefaults.current;
      if (persisted && settings.defaultPoscheckId !== persisted.poscheckId) {
        forgetRegistrationPreference("poscheckId");
      }
      if (persisted && settings.defaultTenaga !== persisted.tenaga) {
        forgetRegistrationPreference("tenaga");
      }
      toast.success("Pengaturan disimpan");
      setOpen(false);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "gagal menyimpan");
    } finally {
      setBusy(false);
    }
  };

  const testServer = async () => {
    if (!settings) return;
    setTesting("server");
    try {
      const result = await api.checkServerHealth(settings.apiBaseUrl);
      if (result.ok) toast.success(`Server siap: ${result.baseUrl}`);
      else toast.error(`Server tidak terjangkau: ${result.baseUrl}`);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "gagal mengecek server");
    } finally {
      setTesting(null);
    }
  };

  const testPrint = async () => {
    if (!settings) return;
    setTesting("print");
    try {
      const result = await api.checkPrintHealth(settings.printApiBaseUrl);
      if (result.ok) toast.success(`Print server siap: ${result.baseUrl}`);
      else toast.error(`Print server tidak terjangkau: ${result.baseUrl}`);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "gagal mengecek print server");
    } finally {
      setTesting(null);
    }
  };

  const serverPoscheckName = serverDefault?.poscheck_id
    ? (poscheck.find((item) => item.id === serverDefault.poscheck_id)?.nama ??
      serverDefault.poscheck_id)
    : "";
  const serverTenagaName = serverDefault?.petugas_id
    ? (petugas.find((item) => item.id === serverDefault.petugas_id)?.nama ??
      serverDefault.petugas_id)
    : "";

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="outline" size="sm" aria-label="Pengaturan">
          <Settings2 />
          <span className="hidden sm:inline">Pengaturan</span>
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Pengaturan</DialogTitle>
          <DialogDescription>
            Koneksi API dan override default pendaftaran. Disimpan di SQLite lokal.
          </DialogDescription>
        </DialogHeader>

        {settings ? (
          <div className="space-y-6">
            <section className="space-y-3">
              <h3 className="text-sm font-semibold">Koneksi</h3>
              <div className="space-y-1.5">
                <Label htmlFor="apiBaseUrl">Base URL Server</Label>
                <div className="flex gap-2">
                  <Input
                    id="apiBaseUrl"
                    className="flex-1"
                    value={settings.apiBaseUrl}
                    onChange={(event) => patch({ apiBaseUrl: event.target.value })}
                    placeholder="http://localhost:8080"
                  />
                  <Button
                    type="button"
                    variant="outline"
                    size="icon"
                    onClick={testServer}
                    disabled={testing !== null}
                    aria-label="Tes koneksi server"
                    title="Tes koneksi server"
                  >
                    {testing === "server" ? <Loader2 className="animate-spin" /> : <Play />}
                  </Button>
                </div>
                <p className="text-xs text-muted-foreground">
                  Klik segitiga untuk cek <code>/healthz</code> di server; key APM tidak ikut diuji.
                  Kalau <code>APM_BASE_URL</code> diisi di env, nilai env yang dipakai.
                </p>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="printApiBaseUrl">Base URL Print Server</Label>
                <div className="flex gap-2">
                  <Input
                    id="printApiBaseUrl"
                    className="flex-1"
                    value={settings.printApiBaseUrl}
                    onChange={(event) => patch({ printApiBaseUrl: event.target.value })}
                    placeholder="http://localhost:8081"
                  />
                  <Button
                    type="button"
                    variant="outline"
                    size="icon"
                    onClick={testPrint}
                    disabled={testing !== null}
                    aria-label="Tes koneksi print server"
                    title="Tes koneksi print server"
                  >
                    {testing === "print" ? <Loader2 className="animate-spin" /> : <Play />}
                  </Button>
                </div>
                <p className="text-xs text-muted-foreground">
                  Klik segitiga untuk cek <code>/healthz</code>. Kalau{" "}
                  <code>PRINT_API_BASE_URL</code> diisi di env, nilai env yang dipakai.
                </p>
              </div>
            </section>

            <Separator />

            <section className="space-y-3">
              <h3 className="text-sm font-semibold">Default pendaftaran</h3>
              <p className="text-xs text-muted-foreground">
                Pilihan terakhir di halaman Manual/Batch disimpan di browser maksimal 6 jam dan
                didahulukan. Isian di sini adalah override manual; bila dikosongkan, dipakai default
                server. Daftar lokasi dan petugas tetap dibaca dari server.
              </p>
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label htmlFor="defaultPoscheckId">Lokasi default</Label>
                  <Select
                    value={settings.defaultPoscheckId || SERVER_DEFAULT}
                    onValueChange={(value) =>
                      patch({ defaultPoscheckId: value === SERVER_DEFAULT ? "" : value })
                    }
                  >
                    <SelectTrigger id="defaultPoscheckId" className="w-full">
                      <SelectValue placeholder="Ikuti default server" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value={SERVER_DEFAULT}>Ikuti default server</SelectItem>
                      {poscheck.map((item) => (
                        <SelectItem key={item.id} value={item.id}>
                          {item.nama}
                        </SelectItem>
                      ))}
                      {settings.defaultPoscheckId !== "" &&
                      !poscheck.some((item) => item.id === settings.defaultPoscheckId) ? (
                        <SelectItem value={settings.defaultPoscheckId}>
                          {settings.defaultPoscheckId}
                        </SelectItem>
                      ) : null}
                    </SelectContent>
                  </Select>
                  {poscheck.length === 0 ? (
                    <p className="text-xs text-muted-foreground">
                      Daftar lokasi belum termuat dari server.
                    </p>
                  ) : (
                    <p className="text-xs text-muted-foreground">
                      {serverDefault?.poscheck_id
                        ? `Default server: ${serverPoscheckName}.`
                        : "Belum ada default lokasi dari server."}
                    </p>
                  )}
                </div>

                <div className="space-y-1.5">
                  <Label htmlFor="defaultTenaga">Petugas default</Label>
                  <Select
                    value={settings.defaultTenaga || SERVER_DEFAULT}
                    onValueChange={(value) =>
                      patch({ defaultTenaga: value === SERVER_DEFAULT ? "" : value })
                    }
                  >
                    <SelectTrigger id="defaultTenaga" className="w-full">
                      <SelectValue placeholder="Ikuti default server" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value={SERVER_DEFAULT}>Ikuti default server</SelectItem>
                      {petugas.map((item) => (
                        <SelectItem key={item.id} value={item.id}>
                          {item.nama}
                        </SelectItem>
                      ))}
                      {settings.defaultTenaga !== "" &&
                      !petugas.some((item) => item.id === settings.defaultTenaga) ? (
                        <SelectItem value={settings.defaultTenaga}>
                          {settings.defaultTenaga}
                        </SelectItem>
                      ) : null}
                    </SelectContent>
                  </Select>
                  {petugas.length === 0 ? (
                    <p className="text-xs text-muted-foreground">
                      Daftar petugas belum termuat dari server.
                    </p>
                  ) : (
                    <p className="text-xs text-muted-foreground">
                      {serverDefault?.petugas_id
                        ? `Default server: ${serverTenagaName}.`
                        : "Belum ada default petugas dari server."}
                    </p>
                  )}
                </div>
              </div>
            </section>
          </div>
        ) : (
          <p className="text-sm text-muted-foreground">Memuat pengaturan…</p>
        )}

        <DialogFooter>
          <Button variant="outline" onClick={() => setOpen(false)}>
            Batal
          </Button>
          <Button onClick={save} disabled={busy}>
            {busy ? "Menyimpan…" : "Simpan"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
