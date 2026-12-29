import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import { AlertCircle, ArrowLeft, CheckCircle2, ChevronDown, Columns3, Pencil, Quote, TriangleAlert, Undo2 } from 'lucide-react';
import {
  CATEGORIES,
  CSV_FIELDS,
  EXPENSE_CATEGORIES,
  FINANCE_CATEGORIES,
  IMPORT_SOURCES,
  IMPORT_STATUSES,
  IMPORT_TARGETS,
  RECORD_KINDS,
  formatMoney,
  parseMoney,
  type CsvField,
  type CsvMapping,
  type ImportBatch,
  type ImportRow,
  type ImportRowData,
  type ImportTarget,
  type RecordKind,
} from '@zelo/shared';
import { Button } from '@/components/ui/button';
import { Checkbox, Field, SelectField, TextareaField } from '@/components/ui/field';
import { Alert, Card } from '@/components/ui/misc';
import { Spinner } from '@/components/ui/spinner';
import { useToast } from '@/components/ui/toast';
import { importQuery, useCommitImport, useDiscardImport, useSetMapping, useUndoImport, useUpdateRow } from '@/features/imports/queries';
import { formatIsoDate } from '@/features/properties/ui';
import { centsToText } from '@/features/records/fields';
import { errorMessage } from '@/lib/api';
import { cn } from '@/lib/cn';
import { usePageTitle } from '@/lib/page-title';

type Filter = 'all' | 'errors' | 'warnings' | 'off';

const categoryLabel = (target: ImportTarget, c: string | null) =>
  !c ? null : target === 'expense' ? (FINANCE_CATEGORIES as Record<string, string>)[c] ?? c : (CATEGORIES as Record<string, string>)[c] ?? c;

/** Conferir o que a planilha, a nota ou a IA propôs, corrigir e só então importar. */
export function ImportReviewPage() {
  const { importId } = useParams({ from: '/app/importacoes/$importId' });
  const query = useQuery(importQuery(importId));
  usePageTitle(query.data ? `Importação: ${query.data.filename}` : 'Importação');

  if (query.isPending) {
    return (
      <div className="flex justify-center py-16 text-brand-700">
        <Spinner className="size-6" label="Carregando importação" />
      </div>
    );
  }
  if (query.isError) return <Alert tone="error">{errorMessage(query.error)}</Alert>;
  return <Review batch={query.data} />;
}

function Review({ batch }: { batch: ImportBatch }) {
  const [filter, setFilter] = useState<Filter>('all');
  const reviewing = batch.status === 'review';
  const rows = useMemo(() => {
    const pending = (r: ImportRow) => r.include && r.status === 'pending';
    switch (filter) {
      case 'errors':
        return batch.rows.filter((r) => pending(r) && r.issues.some((i) => i.level === 'error'));
      case 'warnings':
        return batch.rows.filter((r) => pending(r) && r.issues.some((i) => i.level === 'warning'));
      case 'off':
        return batch.rows.filter((r) => !r.include);
      default:
        return batch.rows;
    }
  }, [batch.rows, filter]);
  const backTab = batch.defaultTarget === 'expense' ? 'gastos' : batch.defaultTarget === 'equipment' ? 'equipamentos' : 'historico';

  return (
    <div className={cn(reviewing && 'pb-24')}>
      <Link
        to="/app/imoveis/$propertyId"
        params={{ propertyId: batch.propertyId }}
        search={{ aba: backTab }}
        className="mb-4 inline-flex items-center gap-1.5 text-sm font-semibold text-stone-600 hover:text-stone-900"
      >
        <ArrowLeft className="size-4" aria-hidden /> Voltar ao imóvel
      </Link>
      <header className="mb-5">
        <p className="text-sm font-medium text-stone-500">
          {IMPORT_SOURCES[batch.source]} · {IMPORT_STATUSES[batch.status]}
        </p>
        <h1 className="mt-0.5 text-xl font-bold tracking-tight break-words text-stone-900 sm:text-2xl">{batch.filename}</h1>
        {batch.invoice && (
          <p className="mt-1 text-sm text-stone-600">
            {[
              batch.invoice.issuer,
              batch.invoice.number && `nota nº ${batch.invoice.number}`,
              batch.invoice.issuedOn && formatIsoDate(batch.invoice.issuedOn),
              batch.invoice.totalCents !== null && formatMoney(batch.invoice.totalCents),
            ]
              .filter(Boolean)
              .join(' · ')}
          </p>
        )}
      </header>

      <div className="space-y-4">
        <StatusBanner batch={batch} />
        {batch.ai && reviewing && (
          <Alert tone="info" title={batch.ai.provider === 'fake' ? 'Sugestões do simulador' : 'Sugestões da IA'}>
            Confira cada campo com o documento. Os trechos mostram de onde cada informação saiu; o que estiver em dúvida aparece com aviso.
          </Alert>
        )}
        {batch.csv && reviewing && <MappingEditor batch={batch} />}

        {batch.rows.length > 1 && reviewing && (
          <div className="flex gap-2 overflow-x-auto pb-1" role="group" aria-label="Filtrar linhas">
            {(
              [
                ['all', `Todas (${batch.counts.total})`],
                ['errors', `Com erro (${batch.counts.errors})`],
                ['warnings', `Com aviso (${batch.counts.warnings})`],
                ['off', `Desmarcadas (${batch.rows.filter((r) => !r.include).length})`],
              ] as [Filter, string][]
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                aria-pressed={filter === id}
                onClick={() => setFilter(id)}
                className={cn(
                  'shrink-0 rounded-full px-3 py-1.5 text-sm font-medium ring-1 ring-inset',
                  filter === id ? 'bg-stone-900 text-white ring-stone-900' : 'bg-white text-stone-700 ring-stone-300 hover:bg-stone-50',
                )}
              >
                {label}
              </button>
            ))}
          </div>
        )}

        <ol className="space-y-3" aria-label="Linhas da importação">
          {rows.map((r) => (
            <li key={r.id}>
              <RowCard batch={batch} row={r} />
            </li>
          ))}
          {rows.length === 0 && <li className="py-6 text-center text-sm text-stone-500">Nenhuma linha neste filtro.</li>}
        </ol>
      </div>

      {reviewing && <CommitBar batch={batch} />}
    </div>
  );
}

function StatusBanner({ batch }: { batch: ImportBatch }) {
  const undo = useUndoImport(batch.id);
  const toast = useToast();
  const [kept, setKept] = useState<{ title: string; reason: string }[]>([]);
  if (batch.status === 'done') {
    const until = batch.undoableUntil ? new Date(batch.undoableUntil) : null;
    const canUndo = until && until.getTime() > Date.now();
    return (
      <Alert
        tone="success"
        title={`${batch.counts.created} ${batch.counts.created === 1 ? 'item importado' : 'itens importados'}`}
        action={
          canUndo && (
            <Button
              size="sm"
              variant="secondary"
              loading={undo.isPending}
              onClick={() =>
                undo.mutate(undefined, {
                  onSuccess: (r) => {
                    setKept(r.kept ?? []);
                    toast.success(r.kept?.length ? 'Parte da importação foi desfeita.' : 'Importação desfeita.');
                  },
                  onError: (err) => toast.error(errorMessage(err)),
                })
              }
            >
              <Undo2 className="size-4" aria-hidden /> Desfazer
            </Button>
          )
        }
      >
        {canUndo
          ? `Errou alguma coisa? Dá para desfazer até ${until.toLocaleString('pt-BR', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}.`
          : 'Os itens já estão no imóvel, marcados como importados.'}
        {kept.length > 0 && (
          <ul className="mt-2 list-disc pl-5">
            {kept.map((k, i) => (
              <li key={i}>
                Ficou “{k.title}”: {k.reason}.
              </li>
            ))}
          </ul>
        )}
      </Alert>
    );
  }
  if (batch.status === 'undone') return <Alert tone="info">Esta importação foi desfeita: o que ela criou saiu do imóvel.</Alert>;
  if (batch.error) return <Alert tone="error">{batch.error}</Alert>;
  return null;
}

function MappingEditor({ batch }: { batch: ImportBatch }) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<CsvMapping>(batch.csv!.mapping);
  const save = useSetMapping(batch.id);
  const toast = useToast();
  const headers = batch.csv!.headers;
  const fields = (Object.keys(CSV_FIELDS) as CsvField[]).filter((f) => f !== 'origin' || draft.origin != null);
  return (
    <Card>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        className="flex w-full items-center gap-3 px-4 py-3 text-left sm:px-5"
      >
        <Columns3 className="size-5 shrink-0 text-stone-500" aria-hidden />
        <span className="min-w-0 flex-1">
          <span className="block font-semibold text-stone-900">Colunas da planilha</span>
          <span className="block text-sm text-stone-500">
            {(Object.keys(CSV_FIELDS) as CsvField[])
              .filter((f) => batch.csv!.mapping[f] != null)
              .map((f) => `${CSV_FIELDS[f]} = ${headers[batch.csv!.mapping[f]!]}`)
              .join(' · ') || 'Nenhuma coluna reconhecida'}
          </span>
        </span>
        <ChevronDown className={cn('size-4 shrink-0 text-stone-500 transition-transform', open && 'rotate-180')} aria-hidden />
      </button>
      {open && (
        <div className="space-y-4 border-t border-stone-100 px-4 py-4 sm:px-5">
          <p className="text-sm text-stone-600">Diga qual coluna é cada informação. As linhas que você já editou ficam como estão.</p>
          <div className="grid gap-3 sm:grid-cols-2">
            {fields.map((f) => (
              <SelectField
                key={f}
                label={CSV_FIELDS[f]}
                value={draft[f] ?? ''}
                onChange={(e) => setDraft({ ...draft, [f]: e.target.value === '' ? null : Number(e.target.value) })}
              >
                <option value="">— não tem —</option>
                {headers.map((h, i) => (
                  <option key={i} value={i}>
                    {h}
                  </option>
                ))}
              </SelectField>
            ))}
          </div>
          <Button
            variant="secondary"
            loading={save.isPending}
            onClick={() =>
              save.mutate(draft, {
                onSuccess: () => {
                  toast.success('Linhas lidas de novo com as colunas escolhidas.');
                  setOpen(false);
                },
                onError: (err) => toast.error(errorMessage(err)),
              })
            }
          >
            Ler de novo
          </Button>
        </div>
      )}
    </Card>
  );
}

function RowCard({ batch, row }: { batch: ImportBatch; row: ImportRow }) {
  const update = useUpdateRow(batch.id);
  const toast = useToast();
  const [editing, setEditing] = useState(false);
  // A caixa responde no próprio clique; o lote em cache e o servidor vêm logo atrás.
  const [included, setIncluded] = useState(row.include);
  useEffect(() => setIncluded(row.include), [row.include]);
  const editable = batch.status === 'review' && row.status === 'pending';
  const d = row.data;
  const errors = row.issues.filter((i) => i.level === 'error');
  const warnings = row.issues.filter((i) => i.level === 'warning');
  const change = (input: Parameters<typeof update.mutate>[0]['input']) =>
    update.mutate({ id: row.id, input }, { onError: (err) => toast.error(errorMessage(err)) });
  const titleId = `row-${row.id}-title`;
  const summary = [d.date && formatIsoDate(d.date), d.amountCents !== null && formatMoney(d.amountCents), categoryLabel(row.target, d.category)]
    .filter(Boolean)
    .join(' · ');

  return (
    <Card
      aria-labelledby={titleId}
      className={cn('p-4 sm:p-5', !row.include && 'opacity-70', editable && row.include && errors.length > 0 && 'ring-2 ring-red-300')}
    >
      <div className="flex items-start gap-3">
        {editable ? (
          <input
            type="checkbox"
            checked={included}
            onChange={(e) => {
              const was = row.include;
              setIncluded(e.target.checked);
              update.mutate(
                { id: row.id, input: { include: e.target.checked } },
                {
                  onError: (err) => {
                    setIncluded(was);
                    toast.error(errorMessage(err));
                  },
                },
              );
            }}
            aria-label={`Importar “${d.title ?? 'linha sem descrição'}”`}
            className="mt-1 size-5 shrink-0 rounded border-stone-300 text-brand-700 focus:ring-brand-600"
          />
        ) : (
          <RowStatusIcon row={row} />
        )}
        <div className="min-w-0 flex-1">
          <p id={titleId} className="font-semibold break-words text-stone-900">
            {d.title ?? <span className="text-stone-400 italic">Sem descrição</span>}
          </p>
          <p className="text-sm text-stone-600">{summary || 'Sem data e sem valor'}</p>
          <p className="mt-0.5 text-xs text-stone-400">{row.source.label}</p>
        </div>
      </div>

      {editable && (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <div className="inline-flex rounded-lg bg-stone-100 p-0.5" role="group" aria-label="Entra como">
            {(Object.keys(IMPORT_TARGETS) as ImportTarget[]).map((t) => (
              <button
                key={t}
                type="button"
                aria-pressed={row.target === t}
                disabled={update.isPending}
                onClick={() => row.target !== t && change({ target: t })}
                className={cn(
                  'rounded-md px-3 py-1.5 text-sm font-medium',
                  row.target === t ? 'bg-white text-stone-900 shadow-sm' : 'text-stone-600 hover:text-stone-900',
                )}
              >
                {IMPORT_TARGETS[t]}
              </button>
            ))}
          </div>
          <Button size="sm" variant="ghost" onClick={() => setEditing((e) => !e)} aria-expanded={editing}>
            <Pencil className="size-4" aria-hidden /> {editing ? 'Fechar' : 'Corrigir'}
          </Button>
        </div>
      )}
      {!editable && (
        <p className="mt-2 text-sm text-stone-500">
          {IMPORT_TARGETS[row.target]}
          {row.status === 'created' ? ' · importado' : row.status === 'undone' ? ' · desfeito' : row.include ? '' : ' · não importado'}
        </p>
      )}

      {editable && row.issues.length > 0 && (
        <ul className="mt-3 space-y-1.5">
          {[...errors, ...warnings].map((i, n) => (
            <li key={n} className={cn('flex gap-2 text-sm', i.level === 'error' ? 'text-red-800' : 'text-amber-900')}>
              {i.level === 'error' ? (
                <AlertCircle className="mt-0.5 size-4 shrink-0" aria-label="Erro" />
              ) : (
                <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-label="Aviso" />
              )}
              <span>{i.message}</span>
            </li>
          ))}
        </ul>
      )}

      {row.source.quote && (
        <p className="mt-3 flex gap-2 rounded-lg bg-stone-50 p-2.5 text-sm text-stone-700">
          <Quote className="mt-0.5 size-4 shrink-0 text-stone-400" aria-hidden />
          <span>
            “{row.source.quote}”{row.source.page ? ` (página ${row.source.page})` : ''}
            {row.source.quoteVerified === false && <span className="block text-amber-800">Este trecho não foi encontrado no documento.</span>}
          </span>
        </p>
      )}
      {Object.keys(row.source.raw).length > 0 && (
        <details className="mt-2 text-sm">
          <summary className="cursor-pointer text-stone-500 hover:text-stone-800">Ver o original</summary>
          <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 rounded-lg bg-stone-50 p-2.5">
            {Object.entries(row.source.raw).map(([k, v]) => (
              <div key={k} className="contents">
                <dt className="text-stone-500">{k}</dt>
                <dd className="break-words text-stone-800">{v || '—'}</dd>
              </div>
            ))}
          </dl>
        </details>
      )}

      {editing && editable && <RowEditor row={row} saving={update.isPending} onSave={(data) => change({ data })} onClose={() => setEditing(false)} />}
    </Card>
  );
}

function RowStatusIcon({ row }: { row: ImportRow }) {
  if (row.status === 'created') return <CheckCircle2 className="mt-0.5 size-5 shrink-0 text-brand-700" aria-label="Importado" />;
  return <span className="mt-1.5 size-3 shrink-0 rounded-full bg-stone-300" aria-hidden />;
}

/** Corrige os campos que valem para o destino escolhido. */
function RowEditor({
  row,
  saving,
  onSave,
  onClose,
}: {
  row: ImportRow;
  saving: boolean;
  onSave: (data: Partial<ImportRowData>) => void;
  onClose: () => void;
}) {
  const d = row.data;
  const t = row.target;
  const [title, setTitle] = useState(d.title ?? '');
  const [date, setDate] = useState(d.date ?? '');
  const [amount, setAmount] = useState(centsToText(d.amountCents));
  const [category, setCategory] = useState(d.category ?? '');
  const [paid, setPaid] = useState(d.paid);
  const [provider, setProvider] = useState(d.providerName ?? '');
  const [kind, setKind] = useState<string>(d.kind ?? '');
  const [warranty, setWarranty] = useState(d.warrantyUntil ?? '');
  const [brand, setBrand] = useState(d.brand ?? '');
  const [model, setModel] = useState(d.model ?? '');
  const [notes, setNotes] = useState(d.notes ?? '');
  const cents = parseMoney(amount);
  const amountError = Number.isNaN(cents) ? 'Informe um valor como 180,00.' : undefined;
  const fieldError = (f: keyof ImportRowData) => row.issues.find((i) => i.level === 'error' && i.field === f)?.message;
  const categories: [string, string][] =
    t === 'expense' ? EXPENSE_CATEGORIES.map((c) => [c, FINANCE_CATEGORIES[c]]) : (Object.entries(CATEGORIES) as [string, string][]);

  return (
    <form
      className="mt-4 space-y-3 border-t border-stone-100 pt-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (amountError) return;
        onSave({
          title: title.trim() || null,
          date: date || null,
          amountCents: cents,
          category: category || null,
          paid,
          providerName: provider.trim() || null,
          kind: (kind || null) as RecordKind | null,
          warrantyUntil: warranty || null,
          brand: brand.trim() || null,
          model: model.trim() || null,
          notes: notes.trim() || null,
        });
        onClose();
      }}
    >
      <Field label={t === 'equipment' ? 'Nome do equipamento' : 'Descrição'} value={title} onChange={(e) => setTitle(e.target.value)} maxLength={160} error={fieldError('title')} />
      <div className="grid gap-3 sm:grid-cols-2">
        <Field
          label={t === 'expense' ? (paid ? 'Pago em' : 'Vence em') : t === 'record' ? 'Feito em' : 'Comprado ou instalado em'}
          type="date"
          value={date}
          onChange={(e) => setDate(e.target.value)}
          error={fieldError('date')}
        />
        {t !== 'equipment' && (
          <Field label="Valor (R$)" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} error={amountError ?? fieldError('amountCents')} />
        )}
      </div>
      <SelectField label={t === 'expense' ? 'Categoria' : 'Área'} value={category} onChange={(e) => setCategory(e.target.value)} error={fieldError('category')}>
        <option value="">Escolha…</option>
        {categories.map(([value, label]) => (
          <option key={value} value={value}>
            {label}
          </option>
        ))}
      </SelectField>
      {t === 'expense' && <Checkbox label="Já foi pago" checked={paid} onChange={(e) => setPaid(e.target.checked)} />}
      {t !== 'expense' && <Field label={t === 'record' ? 'Prestador' : 'Loja ou instalador'} value={provider} onChange={(e) => setProvider(e.target.value)} maxLength={120} />}
      {t === 'record' && (
        <SelectField label="Tipo" value={kind} onChange={(e) => setKind(e.target.value)}>
          <option value="">Não informado</option>
          {(Object.keys(RECORD_KINDS) as RecordKind[]).map((k) => (
            <option key={k} value={k}>
              {RECORD_KINDS[k]}
            </option>
          ))}
        </SelectField>
      )}
      {t !== 'expense' && <Field label="Garantia até" type="date" value={warranty} onChange={(e) => setWarranty(e.target.value)} error={fieldError('warrantyUntil')} />}
      {t === 'equipment' && (
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Marca" value={brand} onChange={(e) => setBrand(e.target.value)} maxLength={80} />
          <Field label="Modelo" value={model} onChange={(e) => setModel(e.target.value)} maxLength={80} />
        </div>
      )}
      <TextareaField label="Observações" value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={2000} rows={2} />
      <div className="flex gap-2">
        <Button type="submit" loading={saving}>
          Salvar linha
        </Button>
        <Button variant="ghost" onClick={onClose}>
          Cancelar
        </Button>
      </div>
    </form>
  );
}

function CommitBar({ batch }: { batch: ImportBatch }) {
  const commit = useCommitImport(batch.id);
  const discard = useDiscardImport(batch.id, batch.propertyId);
  const navigate = useNavigate();
  const toast = useToast();
  const { included, errors } = batch.counts;
  return (
    <div className="fixed inset-x-0 bottom-[calc(3.75rem+env(safe-area-inset-bottom))] z-20 border-t border-stone-200 bg-white/95 px-4 py-3 shadow-[0_-4px_12px_rgba(0,0,0,0.04)] backdrop-blur lg:bottom-0 lg:left-64 lg:pb-[max(0.75rem,env(safe-area-inset-bottom))]">
      <div className="mx-auto flex max-w-3xl items-center gap-3">
        <p className="min-w-0 flex-1 text-sm text-stone-600" aria-live="polite">
          {errors > 0 ? (
            <span className="font-medium text-red-800">
              {errors === 1 ? '1 linha com erro' : `${errors} linhas com erro`}: corrija ou desmarque.
            </span>
          ) : included === 0 ? (
            'Nenhuma linha marcada.'
          ) : (
            `${included} de ${batch.counts.total} marcadas.`
          )}
        </p>
        <Button
          variant="ghost"
          size="md"
          loading={discard.isPending}
          onClick={() =>
            discard.mutate(undefined, {
              onSuccess: () => {
                toast.success('Importação descartada. Nada foi cadastrado.');
                void navigate({ to: '/app/imoveis/$propertyId/importar', params: { propertyId: batch.propertyId }, search: {} });
              },
              onError: (err) => toast.error(errorMessage(err)),
            })
          }
        >
          Descartar
        </Button>
        <Button
          disabled={included === 0 || errors > 0}
          loading={commit.isPending}
          onClick={() =>
            commit.mutate(undefined, {
              onSuccess: (r) => {
                toast.success(`${r.batch.counts.created} ${r.batch.counts.created === 1 ? 'item importado' : 'itens importados'}.`);
                window.scrollTo({ top: 0 });
              },
              onError: (err) => toast.error(errorMessage(err)),
            })
          }
        >
          {included > 0 ? `Importar ${included}` : 'Importar'}
        </Button>
      </div>
    </div>
  );
}
