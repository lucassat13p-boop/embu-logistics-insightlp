import { useMemo, useState } from "react";
import { Link } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, FileUp, Info, Loader2, Save } from "lucide-react";
import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { headerSignature } from "@/lib/importer";
import { shiftLabel } from "@/lib/shifts";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Panel } from "./blocks";
import { parseFile, type ParsedFile } from "@/lib/parsers";
import { FLOATING_COLUMNS, fetchFloatingActive, floatingDiff, prepareFloatingFile, readFloatingSheet, suggestFloatingMapping, type FloatingColumnMapping, type FloatingFieldKey } from "@/lib/floating-packages";
import { supabase } from "@/integrations/supabase/client";
import { invalidateImportQueries } from "@/lib/import-cache";

export function FloatingImport() {
  const qc = useQueryClient();
  const [parsed, setParsed] = useState<ParsedFile | null>(null);
  const [sheetInfo, setSheetInfo] = useState<ReturnType<typeof readFloatingSheet> | null>(null);
  const [mapping, setMapping] = useState<FloatingColumnMapping>({});
  const [previous, setPrevious] = useState<Awaited<ReturnType<typeof fetchFloatingActive>> | null>(null);
  const [fileName, setFileName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [confirm, setConfirm] = useState(false);
  const [done, setDone] = useState(false);
  const mapped = useMemo(() => {
    if (!parsed || !sheetInfo) return { preview: null, mapError: "" };
    try { return { preview: prepareFloatingFile(parsed, mapping), mapError: "" }; }
    catch (e) { return { preview: null, mapError: e instanceof Error ? e.message : "Mapeamento inválido." }; }
  }, [parsed, sheetInfo, mapping]);
  const preview = mapped.preview;
  const normalizedHeaders = sheetInfo?.table.headers.map((h) => h.trim().toLowerCase()) ?? [];
  const bothAging = normalizedHeaders.includes("aging") && normalizedHeaders.includes("con");
  function setField(header: string, field: FloatingFieldKey | "") {
    setMapping((current) => {
      const next = { ...current };
      if (field) for (const key of Object.keys(next)) if (next[key] === field) next[key] = "";
      next[header] = field;
      return next;
    });
  }
  async function saveMapping() {
    if (!sheetInfo) return;
    const { data: u } = await supabase.auth.getUser();
    const { error: saveError } = await supabase.from("column_mappings").upsert({ module: "pacotes_flutuantes", name: `PACOTES FLUTUANTES · ${fileName}`, header_signature: headerSignature(sheetInfo.table.headers), mapping, created_by: u.user?.id }, { onConflict: "module,header_signature" });
    if (saveError) toast.error(saveError.message); else toast.success("Mapeamento salvo para futuras importações.");
  }
  const diff = preview && previous ? floatingDiff(previous.rows, preview.rows) : null;
  async function load(file: File) {
    if (!/\.xlsx$/i.test(file.name)) {
      setBusy(false); setParsed(null); setSheetInfo(null); setPrevious(null); setDone(false); setFileName(file.name);
      setError("Este módulo exige um arquivo Excel (.xlsx). Selecione uma planilha no formato XLSX contendo a aba 'Perdidos'.");
      return;
    }
    setBusy(true); setParsed(null); setSheetInfo(null); setPrevious(null); setDone(false); setError(""); setFileName(file.name);
    try {
      const file_ = await parseFile(file);
      const info = readFloatingSheet(file_);
      let nextMapping = suggestFloatingMapping(info.table.headers);
      const { data: saved } = await supabase.from("column_mappings").select("mapping").eq("module", "pacotes_flutuantes").eq("header_signature", headerSignature(info.table.headers)).maybeSingle();
      if (saved?.mapping && typeof saved.mapping === "object" && !Array.isArray(saved.mapping)) {
        const allowed = new Set<string>(FLOATING_COLUMNS.map(([key]) => key));
        nextMapping = Object.fromEntries(info.table.headers.map((h) => { const v = (saved.mapping as Record<string, unknown>)[h]; return [h, typeof v === "string" && allowed.has(v) ? v as FloatingFieldKey : ""]; }));
        toast.info("Mapeamento salvo reaplicado.");
      }
      const active = await fetchFloatingActive();
      setPrevious(active); setMapping(nextMapping); setSheetInfo(info); setParsed(file_);
    } catch (e) { setError(e instanceof Error ? e.message : "Não foi possível ler o arquivo. A base atual foi preservada."); }
    finally { setBusy(false); }
  }
  async function save() {
    if (!preview || !previous || busy) return;
    setBusy(true); setError("");
    try {
      // Generated RPC types omit SQL parameter nullability; null means no prior snapshot.
      const { data, error: saveError } = await supabase.rpc("replace_floating_snapshot", { p_rows: preview.rows, p_file_name: fileName, p_sheet_name: preview.sheetName, p_expected_batch: previous.batchId as string, p_headers: preview.headers });
      if (saveError) throw saveError;
      const batchId = data && typeof data === "object" && !Array.isArray(data) && typeof data.batchId === "string" ? data.batchId : null;
      if (!batchId) throw new Error("Não foi possível confirmar a atualização.");
      await invalidateImportQueries(qc, { module: "pacotes_flutuantes", batchId });
      setDone(true); toast.success("Lista ativa de Pacotes Flutuantes atualizada.");
    } catch (e) {
      setError(e instanceof Error ? e.message : "A atualização não foi concluída. A base anterior foi preservada.");
      try { setPrevious(await fetchFloatingActive()); } catch { setPrevious(null); }
    } finally { setBusy(false); setConfirm(false); }
  }
  return <div className="space-y-4"><Panel title="Arquivo de Pacotes Flutuantes">
    <p className="mb-3 text-sm text-muted-foreground">Excel (.xlsx) · Aba Perdidos · Lista completa e atual</p>
    <p className="mb-3 flex items-start gap-2 rounded-md border border-primary/30 bg-primary-soft p-2 text-xs">
      <Info className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
      <span>
        <span className="font-semibold">Formato recomendado: Excel (.xlsx)</span>
        <br />
        <span className="text-muted-foreground">Envie uma planilha Excel (.xlsx) contendo a aba 'Perdidos'. O sistema utilizará exclusivamente os dados dessa aba.</span>
      </span>
    </p>
    <label className={cn("flex cursor-pointer items-center gap-3 rounded-md border border-dashed p-3 text-sm hover:border-primary", busy && "pointer-events-none opacity-50")}>
      <FileUp className="h-5 w-5 text-primary" />
      <span className="truncate">{sheetInfo || (busy && fileName) ? fileName : "Selecionar arquivo (.xlsx)"}</span>
      <input type="file" className="hidden" accept=".xlsx" disabled={busy} aria-label="Arquivo de Pacotes Flutuantes" onChange={(event) => { const file = event.target.files?.[0]; if (file) void load(file); event.target.value = ""; }} />
    </label>
    {busy && <p className="mt-3 flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" />Processando…</p>}
    {error && <p role="alert" className="mt-3 text-sm text-destructive">{error}</p>}
  </Panel>
  {sheetInfo && !done && <Panel title="2. Estrutura e mapeamento" subtitle="Coluna do arquivo → Campo do sistema" action={<Button size="sm" variant="outline" onClick={() => void saveMapping()}><Save className="mr-1 h-4 w-4" />Salvar mapeamento</Button>}>
    <div className="mb-4 grid gap-3 md:grid-cols-2">
      <div className="space-y-1.5"><Label>Planilha</Label><Input value={`${sheetInfo.sheetName} (${sheetInfo.table.body.length} linhas)`} disabled /><p className="text-xs text-primary">Somente a aba Perdidos é utilizada.</p></div>
      <div className="space-y-1.5"><Label>Linha do cabeçalho</Label><Input value={sheetInfo.headerIndex + 1} disabled /></div>
    </div>
    {bothAging && <p className="mb-3 text-xs text-muted-foreground">As colunas Aging e con estão presentes. Escolha qual delas corresponde ao campo Aging; os valores não são combinados.</p>}
    <div className="overflow-x-auto rounded-md border"><table className="w-full min-w-[560px] text-sm">
      <thead className="bg-muted/60 text-left text-xs uppercase text-muted-foreground"><tr><th className="px-3 py-2">Coluna do arquivo</th><th className="px-3 py-2">Exemplo</th><th className="px-3 py-2">Campo do sistema</th></tr></thead>
      <tbody>{sheetInfo.table.headers.map((h) => {
        const sample = sheetInfo.table.body.find((r) => !r.empty && r.values[h] !== null && r.values[h] !== undefined && r.values[h] !== "")?.values[h];
        return <tr key={h} className="border-t"><td className="px-3 py-2 font-medium">{shiftLabel(h)}</td><td className="max-w-[220px] truncate px-3 py-2 text-muted-foreground">{sample === undefined || sample === null ? "—" : shiftLabel(String(sample))}</td><td className="px-3 py-2">
          <Select value={mapping[h] || "__none"} onValueChange={(v) => setField(h, v === "__none" ? "" : v as FloatingFieldKey)}><SelectTrigger className="h-8"><SelectValue /></SelectTrigger>
            <SelectContent><SelectItem value="__none">IGNORAR — não importar</SelectItem>{FLOATING_COLUMNS.map(([key, name]) => <SelectItem key={key} value={key}>{name}{key === "order_id" ? " *" : ""}</SelectItem>)}</SelectContent></Select>
        </td></tr>;
      })}</tbody>
    </table></div>
    <p className="mt-2 text-xs text-muted-foreground">* Campo obrigatório. Cada campo pode ser associado a apenas uma coluna.</p>
    {mapped.mapError && <p role="alert" className="mt-3 text-sm text-destructive">{mapped.mapError}</p>}
  </Panel>}
  {preview && diff && !done && <Panel title="Resumo da atualização" subtitle={`${fileName} · ${preview.sheetName}`}>
    <div className="grid gap-3 sm:grid-cols-3">{[["Novos", diff.new], ["Permanecem", diff.remain], ["Saem da lista", diff.leave]].map(([label, value]) => <div key={label} className="rounded-md border p-3"><p className="text-sm text-muted-foreground">{label}</p><p className="mt-1 text-2xl font-bold tabular-nums">{Number(value).toLocaleString("pt-BR")}</p></div>)}</div>
    <p className="mt-3 text-sm">{preview.rows.length.toLocaleString("pt-BR")} pacotes na nova lista ativa.</p>
    {preview.missing.length > 0 && <p className="mt-2 text-xs text-muted-foreground">Colunas não informadas: {preview.missing.join(", ")}.</p>}
    {(preview.invalidDates > 0 || preview.invalidValues > 0) && <p className="mt-2 text-xs text-muted-foreground">Datas inválidas: {preview.invalidDates} · Valores inválidos: {preview.invalidValues}. Permanecem como não informados.</p>}
    {preview.duplicates > 0 && <p className="mt-2 text-xs text-muted-foreground">Linhas repetidas idênticas ignoradas: {preview.duplicates}.</p>}
    <div className="mt-4 overflow-x-auto rounded-md border"><table className="w-full text-sm"><thead className="bg-muted text-left"><tr><th className="p-2">BR</th><th className="p-2">Data</th><th className="p-2">Motorista</th><th className="p-2">Cluster</th></tr></thead><tbody>{preview.rows.slice(0, 8).map((row) => <tr key={row.order_id} className="border-t"><td className="p-2">{row.order_id}</td><td className="p-2">{row.record_date?.split("-").reverse().join("/") ?? "Sem informação"}</td><td className="p-2">{row.driver_name ?? "Sem informação"}</td><td className="p-2">{row.route ?? "Sem informação"}</td></tr>)}</tbody></table></div>
    <div className="mt-4 flex justify-end"><Button disabled={busy} onClick={() => setConfirm(true)}><FileUp className="h-4 w-4" />Confirmar atualização</Button></div>
  </Panel>}
  {done && <div className="flex flex-wrap items-center gap-3 rounded-md border border-success/40 bg-success/10 p-4"><CheckCircle2 className="h-5 w-5 text-success" /><p className="flex-1 text-sm font-semibold">Lista ativa atualizada com sucesso.</p><Button asChild><Link to="/m/$slug" params={{ slug: "pacotes-flutuantes" }}>Abrir Pacotes Flutuantes</Link></Button></div>}
  <AlertDialog open={confirm} onOpenChange={(open) => { if (!busy) setConfirm(open); }}><AlertDialogContent><AlertDialogHeader><AlertDialogTitle>Substituir a lista ativa?</AlertDialogTitle><AlertDialogDescription>Novos: {diff?.new} · Permanecem: {diff?.remain} · Saem da lista: {diff?.leave}. Os dados dos pacotes que permanecem serão atualizados. A lista anterior ficará somente no histórico técnico.</AlertDialogDescription></AlertDialogHeader><AlertDialogFooter><AlertDialogCancel disabled={busy}>Cancelar</AlertDialogCancel><AlertDialogAction disabled={busy} onClick={(event) => { event.preventDefault(); void save(); }}>{busy ? "Atualizando…" : "Aplicar nova base completa"}</AlertDialogAction></AlertDialogFooter></AlertDialogContent></AlertDialog>
  </div>;
}
