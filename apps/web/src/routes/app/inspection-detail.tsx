import { useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import { ArrowLeft, Camera, CheckCircle2, ClipboardList, Columns2, Download, ExternalLink, Fingerprint, MessageSquare, Plus, RotateCcw, Trash2 } from 'lucide-react';
import {
  ITEM_CONDITIONS,
  RISK_DESCRIPTION,
  RISK_LEVELS,
  RISKS_THAT_OPEN_ISSUES,
  can,
  compareInspections,
  inspectionTitle,
  needsRisk,
  type ComparisonRow,
  type InspectionDetail,
  type InspectionItem,
  type ItemCondition,
  type MemberRole,
  type RiskLevel,
} from '@zelo/shared';
import { Button } from '@/components/ui/button';
import { TextareaField } from '@/components/ui/field';
import { Alert, Card, CardHeader } from '@/components/ui/misc';
import { Spinner } from '@/components/ui/spinner';
import { useToast } from '@/components/ui/toast';
import { inspectionQuery, useDeleteInspectionItem, useInspectionAction, useSaveInspectionItem } from '@/features/leases/queries';
import { propertyQuery } from '@/features/properties/queries';
import { formatIsoDate } from '@/features/properties/ui';
import { AttachmentGallery, InstantUpload } from '@/features/records/attachments';
import { errorMessage } from '@/lib/api';
import { cn } from '@/lib/cn';
import { formatDate } from '@/lib/format';
import { usePageTitle } from '@/lib/page-title';

const CONDITION_ORDER: ItemCondition[] = ['new', 'good', 'fair', 'damaged', 'missing', 'na'];
const CONDITION_STYLE: Record<ItemCondition, string> = {
  new: 'bg-brand-700 text-white ring-brand-700',
  good: 'bg-brand-600 text-white ring-brand-600',
  fair: 'bg-amber-500 text-white ring-amber-500',
  damaged: 'bg-red-600 text-white ring-red-600',
  missing: 'bg-red-800 text-white ring-red-800',
  na: 'bg-stone-500 text-white ring-stone-500',
};
const CONDITION_BADGE: Record<ItemCondition, string> = {
  new: 'bg-brand-50 text-brand-800 ring-brand-200',
  good: 'bg-brand-50 text-brand-800 ring-brand-200',
  fair: 'bg-amber-50 text-amber-900 ring-amber-200',
  damaged: 'bg-red-50 text-red-800 ring-red-200',
  missing: 'bg-red-50 text-red-800 ring-red-200',
  na: 'bg-stone-100 text-stone-600 ring-stone-200',
};

const RISK_ORDER: RiskLevel[] = ['critical', 'medium', 'minimal'];
const RISK_STYLE: Record<RiskLevel, string> = {
  critical: 'bg-red-700 text-white ring-red-700',
  medium: 'bg-amber-600 text-white ring-amber-600',
  minimal: 'bg-stone-600 text-white ring-stone-600',
};
const RISK_BADGE: Record<RiskLevel, string> = {
  critical: 'bg-red-50 text-red-800 ring-red-200',
  medium: 'bg-amber-50 text-amber-900 ring-amber-200',
  minimal: 'bg-stone-100 text-stone-700 ring-stone-200',
};

function RiskBadge({ risk }: { risk: RiskLevel }) {
  return (
    <span className={cn('inline-flex shrink-0 items-center rounded-full px-2 py-0.5 text-xs font-semibold ring-1 ring-inset', RISK_BADGE[risk])}>
      Risco {RISK_LEVELS[risk].toLowerCase()}
    </span>
  );
}

/** Para onde volta: o laudo e a periódica ficam em Vistorias; as da locação, em Locação. */
const backTab = (v: InspectionDetail) => (v.leaseId && v.kind !== 'technical' ? ('locacao' as const) : ('vistorias' as const));

function ConditionBadge({ condition }: { condition: ItemCondition | null }) {
  if (!condition) return <span className="text-[13px] text-stone-400">Sem avaliação</span>;
  return (
    <span className={cn('inline-flex shrink-0 items-center rounded-full px-2 py-0.5 text-xs font-semibold ring-1 ring-inset', CONDITION_BADGE[condition])}>
      {ITEM_CONDITIONS[condition]}
    </span>
  );
}

function groupByRoom<T extends { roomName: string }>(items: readonly T[]) {
  const groups: { name: string; items: T[] }[] = [];
  for (const item of items) {
    const last = groups.at(-1);
    if (last && last.name === item.roomName) last.items.push(item);
    else groups.push({ name: item.roomName, items: [item] });
  }
  return groups;
}

/** Uma vistoria: preencher ambiente por ambiente no celular, finalizar, baixar o laudo e comparar. */
export function InspectionDetailPage() {
  const { inspectionId } = useParams({ from: '/app/vistorias/$inspectionId' });
  const query = useQuery(inspectionQuery(inspectionId));
  const property = useQuery({ ...propertyQuery(query.data?.propertyId ?? ''), enabled: Boolean(query.data) });
  const [comparing, setComparing] = useState(false);
  usePageTitle(query.data ? inspectionTitle(query.data.kind) : 'Vistoria');

  if (query.isPending) {
    return (
      <div className="flex justify-center py-16 text-brand-700">
        <Spinner className="size-6" label="Carregando vistoria" />
      </div>
    );
  }
  if (query.isError) return <Alert tone="error">{errorMessage(query.error)}</Alert>;

  const v = query.data;
  const role = property.data?.role;
  const canEdit = role ? can(role, 'inspections.edit') : false;
  const isTenant = role === 'tenant';
  const draft = v.status === 'draft';
  const technical = v.kind === 'technical';

  return (
    <div className={cn(draft && canEdit && 'pb-20')}>
      <Link
        to="/app/imoveis/$propertyId"
        params={{ propertyId: v.propertyId }}
        search={{ aba: role === 'tenant' ? 'locacao' : backTab(v) }}
        className="mb-4 inline-flex items-center gap-1.5 text-sm font-medium text-stone-600 hover:text-stone-900"
      >
        <ArrowLeft className="size-4" aria-hidden /> {property.data?.name ?? 'Imóvel'}
      </Link>
      <header className="mb-6">
        <h1 className="text-2xl font-bold tracking-tight text-stone-900 sm:text-[28px]">{inspectionTitle(v.kind)}</h1>
        <p className="mt-1 text-sm text-stone-600">
          {formatIsoDate(v.performedOn)}
          {v.inspectorName && ` · ${technical ? 'responsável' : 'por'} ${v.inspectorName}`}
          {v.technicalRegistry && ` · ${v.technicalRegistry}`}
          {v.artNumber && ` · ART ${v.artNumber}`}
          {v.tenantName && ` · inquilino ${v.tenantName}`}
        </p>
      </header>

      <div className="space-y-6">
        {draft ? (
          canEdit &&
          (technical ? (
            <>
              <Alert tone="info">
                Avalie cada item e, nos regulares, danificados ou faltando, classifique o risco: crítico (corrigir já), médio (programar)
                ou mínimo (acompanhar). Ao finalizar, os críticos e médios podem virar solicitações.
              </Alert>
              <SignatureCard inspection={v} />
            </>
          ) : (
            <Alert tone="info">
              Avalie cada item tocando no estado e fotografe o que importa. Use “Não se aplica” no que não existe. Ao finalizar, a
              vistoria ganha uma impressão digital e não muda mais.
            </Alert>
          ))
        ) : (
          <DoneCard inspection={v} canEdit={canEdit} isTenant={isTenant} role={role} />
        )}

        {v.compareWithId && !draft && (
          <Button variant="secondary" onClick={() => setComparing((c) => !c)} aria-pressed={comparing}>
            <Columns2 className="size-4" aria-hidden /> {comparing ? 'Ver só esta vistoria' : 'Comparar com a de entrada'}
          </Button>
        )}

        {comparing && v.compareWithId ? (
          <Comparison beforeId={v.compareWithId} after={v} />
        ) : (
          groupByRoom(v.items).map((room) => (
            <RoomCard key={room.name} inspection={v} name={room.name} items={room.items} editable={draft && canEdit} />
          ))
        )}

        {draft && canEdit && <AddItem inspection={v} />}
        {draft && canEdit && <DeleteDraft inspection={v} />}
      </div>

      {draft && canEdit && <FinalizeBar inspection={v} />}
    </div>
  );
}

function RoomCard({ inspection, name, items, editable }: { inspection: InspectionDetail; name: string; items: InspectionItem[]; editable: boolean }) {
  const filled = items.filter((i) => i.condition).length;
  return (
    <Card>
      <CardHeader title={name} description={editable ? `${filled} de ${items.length} avaliados` : undefined} />
      <ul className="divide-y divide-stone-100">
        {items.map((item) => (
          <ItemRow key={item.id} inspection={inspection} item={item} editable={editable} />
        ))}
      </ul>
      {editable && <AddItemInline inspection={inspection} roomName={name} roomId={items[0]?.roomId ?? null} />}
    </Card>
  );
}

function ItemRow({ inspection, item, editable }: { inspection: InspectionDetail; item: InspectionItem; editable: boolean }) {
  const save = useSaveInspectionItem(inspection.id);
  const remove = useDeleteInspectionItem(inspection.id);
  const toast = useToast();
  const [pending, setPending] = useState<ItemCondition | null | undefined>(undefined);
  const [noteOpen, setNoteOpen] = useState(false);
  const [note, setNote] = useState(item.notes ?? '');
  const [photosOpen, setPhotosOpen] = useState(false);
  const shown = pending !== undefined ? pending : item.condition;
  const [pendingRisk, setPendingRisk] = useState<RiskLevel | null | undefined>(undefined);
  const shownRisk = pendingRisk !== undefined ? pendingRisk : item.risk;
  const asksRisk = needsRisk(inspection.kind, shown);

  async function chooseRisk(risk: RiskLevel) {
    const next = shownRisk === risk ? null : risk;
    setPendingRisk(next);
    try {
      await save.mutateAsync({ id: item.id, risk: next });
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setPendingRisk(undefined);
    }
  }

  async function choose(condition: ItemCondition) {
    const next = shown === condition ? null : condition;
    setPending(next);
    try {
      await save.mutateAsync({ id: item.id, condition: next });
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setPending(undefined);
    }
  }

  async function saveNote() {
    if ((note.trim() || null) === (item.notes ?? null)) return;
    try {
      await save.mutateAsync({ id: item.id, notes: note.trim() || null });
    } catch (err) {
      toast.error(errorMessage(err));
    }
  }

  async function del() {
    if (!window.confirm(`Tirar "${item.label}" da vistoria?`)) return;
    try {
      await remove.mutateAsync(item.id);
    } catch (err) {
      toast.error(errorMessage(err));
    }
  }

  if (!editable) {
    return (
      <li className="px-5 py-3.5 sm:px-6">
        <div className="flex flex-wrap items-start gap-x-3 gap-y-1">
          <span className="min-w-40 flex-1 font-medium break-words text-stone-900">{item.label}</span>
          <span className="flex flex-wrap justify-end gap-1">
            <ConditionBadge condition={item.condition} />
            {item.risk && <RiskBadge risk={item.risk} />}
          </span>
        </div>
        {item.notes && <p className="mt-1 text-sm whitespace-pre-line text-stone-600">{item.notes}</p>}
        {item.issueId && (
          <Link
            to="/app/solicitacoes/$issueId"
            params={{ issueId: item.issueId }}
            className="mt-1 inline-flex items-center gap-1 text-[13px] font-semibold text-brand-700 hover:underline"
          >
            <ExternalLink className="size-3.5" aria-hidden /> Ver a solicitação
          </Link>
        )}
        {item.attachments.length > 0 && (
          <div className="mt-2">
            <AttachmentGallery attachments={item.attachments} canDelete={false} />
          </div>
        )}
      </li>
    );
  }

  return (
    <li className="px-5 py-4 sm:px-6">
      <div className="flex items-start gap-2">
        <span className="min-w-0 flex-1 font-medium text-stone-900">{item.label}</span>
        <button
          type="button"
          onClick={del}
          className="-mt-1 rounded-md p-1.5 text-stone-400 hover:bg-stone-100 hover:text-red-700"
          aria-label={`Tirar ${item.label} da vistoria`}
        >
          <Trash2 className="size-4" />
        </button>
      </div>
      <div className="mt-2 grid grid-cols-3 gap-1.5 sm:flex sm:flex-wrap" role="group" aria-label={`Estado de ${item.label}`}>
        {CONDITION_ORDER.map((c) => (
          <button
            key={c}
            type="button"
            aria-pressed={shown === c}
            onClick={() => choose(c)}
            className={cn(
              'min-h-10 rounded-lg px-2.5 py-2 text-[13px] font-semibold ring-1 transition-colors ring-inset sm:min-h-0 sm:py-1.5',
              shown === c ? CONDITION_STYLE[c] : 'bg-white text-stone-700 ring-stone-200 hover:bg-stone-50',
            )}
          >
            {c === 'na' ? 'Não se aplica' : ITEM_CONDITIONS[c]}
          </button>
        ))}
      </div>
      {asksRisk && (
        <div className="mt-2 rounded-lg bg-stone-50 p-2 ring-1 ring-stone-200 ring-inset">
          <p className="mb-1.5 px-0.5 text-[13px] font-medium text-stone-700">
            Risco{!shownRisk && <span className="font-normal text-red-700"> · falta classificar</span>}
          </p>
          <div className="grid grid-cols-3 gap-1.5" role="group" aria-label={`Risco de ${item.label}`}>
            {RISK_ORDER.map((r) => (
              <button
                key={r}
                type="button"
                aria-pressed={shownRisk === r}
                title={RISK_DESCRIPTION[r]}
                onClick={() => chooseRisk(r)}
                className={cn(
                  'min-h-10 rounded-lg px-2 py-2 text-[13px] font-semibold ring-1 transition-colors ring-inset sm:min-h-0 sm:py-1.5',
                  shownRisk === r ? RISK_STYLE[r] : 'bg-white text-stone-700 ring-stone-200 hover:bg-stone-100',
                )}
              >
                {RISK_LEVELS[r]}
              </button>
            ))}
          </div>
          {shownRisk && <p className="mt-1.5 px-0.5 text-[12px] leading-snug text-stone-500">{RISK_DESCRIPTION[shownRisk]}</p>}
        </div>
      )}
      <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1">
        <button
          type="button"
          onClick={() => setNoteOpen((o) => !o)}
          className="inline-flex items-center gap-1 text-[13px] font-semibold text-brand-700 hover:underline"
          aria-expanded={noteOpen || Boolean(item.notes)}
        >
          <MessageSquare className="size-3.5" aria-hidden /> {item.notes ? 'Observação' : 'Anotar'}
        </button>
        <button
          type="button"
          onClick={() => setPhotosOpen((o) => !o)}
          className="inline-flex items-center gap-1 text-[13px] font-semibold text-brand-700 hover:underline"
          aria-expanded={photosOpen}
        >
          <Camera className="size-3.5" aria-hidden /> {item.attachments.length ? `${item.attachments.length} foto(s)` : 'Foto'}
        </button>
      </div>
      {(noteOpen || item.notes) && (
        <div className="mt-2">
          <textarea
            aria-label={`Observação sobre ${item.label}`}
            rows={2}
            placeholder="Ex.: risco no canto inferior, pintura descascando"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            onBlur={saveNote}
            maxLength={1000}
            className="block w-full rounded-lg border-0 bg-white px-3 py-2 text-sm ring-1 ring-stone-200 ring-inset placeholder:text-stone-400 focus:ring-2 focus:ring-brand-600"
          />
        </div>
      )}
      {item.attachments.length > 0 && (
        <div className="mt-2">
          <AttachmentGallery attachments={item.attachments} canDelete />
        </div>
      )}
      {photosOpen && (
        <div className="mt-2">
          <InstantUpload propertyId={inspection.propertyId} target={{ inspectionItemId: item.id }} existingCount={item.attachments.length} />
        </div>
      )}
    </li>
  );
}

function AddItemInline({ inspection, roomName, roomId }: { inspection: InspectionDetail; roomName: string; roomId: string | null }) {
  const { addItem } = useInspectionAction(inspection.id);
  const toast = useToast();
  const [label, setLabel] = useState('');
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (label.trim().length < 2) return;
    try {
      await addItem.mutateAsync(roomId ? { roomId, label: label.trim() } : { roomName, label: label.trim() });
      setLabel('');
    } catch (err) {
      toast.error(errorMessage(err));
    }
  }
  return (
    <form onSubmit={submit} className="flex gap-2 border-t border-stone-100 px-5 py-3 sm:px-6">
      <input
        value={label}
        onChange={(e) => setLabel(e.target.value)}
        maxLength={80}
        placeholder={`Outro item em ${roomName}`}
        aria-label={`Novo item em ${roomName}`}
        className="min-w-0 flex-1 rounded-lg border-0 bg-stone-50 px-3 py-2 text-sm ring-1 ring-stone-200 ring-inset placeholder:text-stone-400 focus:ring-2 focus:ring-brand-600"
      />
      <Button type="submit" size="sm" variant="secondary" loading={addItem.isPending} disabled={label.trim().length < 2}>
        <Plus className="size-4" aria-hidden /> Item
      </Button>
    </form>
  );
}

/** Um ambiente que não está na lista (área externa, garagem). */
function AddItem({ inspection }: { inspection: InspectionDetail }) {
  const { addItem } = useInspectionAction(inspection.id);
  const toast = useToast();
  const [room, setRoom] = useState('');
  const [label, setLabel] = useState('');
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (room.trim().length < 2 || label.trim().length < 2) return;
    try {
      await addItem.mutateAsync({ roomName: room.trim(), label: label.trim() });
      setLabel('');
      toast.success('Item adicionado.');
    } catch (err) {
      toast.error(errorMessage(err));
    }
  }
  const input =
    'min-w-0 rounded-lg border-0 bg-white px-3 py-2 text-sm ring-1 ring-stone-200 ring-inset placeholder:text-stone-400 focus:ring-2 focus:ring-brand-600';
  return (
    <form onSubmit={submit} className="rounded-xl bg-stone-50 p-4 ring-1 ring-stone-200 ring-inset">
      <p className="text-sm font-medium text-stone-800">Outro ambiente</p>
      <div className="mt-2 grid gap-2 sm:grid-cols-[1fr_1fr_auto]">
        <input value={room} onChange={(e) => setRoom(e.target.value)} maxLength={60} placeholder="Ex.: Garagem" aria-label="Ambiente" className={input} />
        <input value={label} onChange={(e) => setLabel(e.target.value)} maxLength={80} placeholder="Ex.: Portão" aria-label="Item" className={input} />
        <Button type="submit" size="sm" variant="secondary" loading={addItem.isPending} disabled={room.trim().length < 2 || label.trim().length < 2}>
          <Plus className="size-4" aria-hidden /> Adicionar
        </Button>
      </div>
    </form>
  );
}

function FinalizeBar({ inspection: v }: { inspection: InspectionDetail }) {
  const { finalize } = useInspectionAction(v.id);
  const toast = useToast();
  const missing = v.itemCount - v.filledCount;
  const unrated = v.items.filter((i) => needsRisk(v.kind, i.condition) && !i.risk).length;
  const noun = v.kind === 'technical' ? 'o laudo' : 'a vistoria';
  async function submit() {
    if (!window.confirm(`Finalizar ${noun}? Depois disso os itens e as fotos não mudam mais (dá para reabrir em até 48 horas).`)) return;
    try {
      await finalize.mutateAsync();
      toast.success(v.kind === 'technical' ? 'Laudo finalizado.' : 'Vistoria finalizada.');
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } catch (err) {
      toast.error(errorMessage(err));
    }
  }
  const percent = v.itemCount ? Math.round((v.filledCount / v.itemCount) * 100) : 0;
  return (
    <div className="fixed inset-x-0 bottom-[calc(3.75rem+env(safe-area-inset-bottom))] z-20 border-t border-stone-200 bg-white/95 px-4 py-3 shadow-[0_-4px_12px_rgba(0,0,0,0.04)] backdrop-blur lg:bottom-0 lg:left-64 lg:pb-[max(0.75rem,env(safe-area-inset-bottom))]">
      <div className="mx-auto flex max-w-5xl items-center gap-4">
        <div className="min-w-0 flex-1">
          <p className="text-sm font-semibold text-stone-900">
            {v.filledCount} de {v.itemCount} avaliados
            {unrated > 0 && <span className="font-medium text-red-700"> · falta o risco de {unrated}</span>}
          </p>
          <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-stone-100" role="progressbar" aria-valuenow={percent} aria-valuemin={0} aria-valuemax={100} aria-label="Itens avaliados">
            <div className="h-full rounded-full bg-brand-600 transition-[width]" style={{ width: `${percent}%` }} />
          </div>
        </div>
        <Button
          onClick={submit}
          loading={finalize.isPending}
          disabled={missing > 0 || unrated > 0 || v.itemCount === 0}
          title={missing > 0 ? `Faltam ${missing} itens` : unrated > 0 ? `Falta o risco de ${unrated} problemas` : undefined}
        >
          <CheckCircle2 className="size-4" aria-hidden /> Finalizar
        </Button>
      </div>
    </div>
  );
}

function DeleteDraft({ inspection }: { inspection: InspectionDetail }) {
  const { remove } = useInspectionAction(inspection.id);
  const navigate = useNavigate();
  const toast = useToast();
  async function del() {
    if (!window.confirm('Excluir este rascunho de vistoria, com as fotos? Não dá para desfazer.')) return;
    try {
      await remove.mutateAsync();
      toast.success('Rascunho excluído.');
      void navigate({ to: '/app/imoveis/$propertyId', params: { propertyId: inspection.propertyId }, search: { aba: backTab(inspection) } });
    } catch (err) {
      toast.error(errorMessage(err));
    }
  }
  return (
    <div className="text-right">
      <button type="button" onClick={del} className="text-sm font-medium text-red-700 hover:underline">
        Excluir rascunho
      </button>
    </div>
  );
}

/** Finalizada: a impressão digital, o laudo, reabrir no prazo e a ciência do inquilino. */
function DoneCard({
  inspection: v,
  canEdit,
  isTenant,
  role,
}: {
  inspection: InspectionDetail;
  canEdit: boolean;
  isTenant: boolean;
  role: MemberRole | undefined;
}) {
  const { reopen, ack, openIssues } = useInspectionAction(v.id);
  const technical = v.kind === 'technical';
  const toOpen = v.items.filter((i) => i.risk && RISKS_THAT_OPEN_ISSUES.includes(i.risk) && !i.issueId).length;
  const opened = v.items.filter((i) => i.issueId).length;
  async function doOpenIssues() {
    try {
      const r = await openIssues.mutateAsync();
      toast.success(r.created === 1 ? '1 solicitação aberta.' : `${r.created} solicitações abertas.`);
    } catch (err) {
      toast.error(errorMessage(err));
    }
  }
  const toast = useToast();
  const [note, setNote] = useState('');
  async function doReopen() {
    if (!window.confirm('Reabrir para corrigir? A impressão digital atual deixa de valer e uma nova é gerada ao finalizar.')) return;
    try {
      await reopen.mutateAsync();
      toast.success('Vistoria reaberta.');
    } catch (err) {
      toast.error(errorMessage(err));
    }
  }
  async function doAck() {
    try {
      await ack.mutateAsync(note.trim() || null);
      toast.success('Ciência registrada.');
    } catch (err) {
      toast.error(errorMessage(err));
    }
  }
  return (
    <Card>
      <div className="space-y-4 px-5 py-5 sm:px-6">
        <div className="flex items-start gap-3">
          <CheckCircle2 className="mt-0.5 size-5 shrink-0 text-brand-700" aria-hidden />
          <div className="min-w-0">
            <p className="font-semibold text-stone-900">
              Finalizada{v.finalizedAt && ` em ${formatDate(v.finalizedAt)}`}
              {v.finalizedByName && ` por ${v.finalizedByName}`}
            </p>
            <p className="mt-0.5 text-sm text-stone-600">
              {technical
                ? `${v.riskCounts.critical} crítico, ${v.riskCounts.medium} médio, ${v.riskCounts.minimal} mínimo`
                : `${v.itemCount} itens${v.problemCount > 0 ? `, ${v.problemCount} com problema` : ''}`}{' '}
              · {v.photoCount} {v.photoCount === 1 ? 'foto' : 'fotos'}
            </p>
          </div>
        </div>
        {v.fingerprint && (
          <div className="flex items-start gap-2 rounded-lg bg-stone-50 px-3 py-2.5 ring-1 ring-stone-200 ring-inset">
            <Fingerprint className="mt-0.5 size-4 shrink-0 text-stone-500" aria-hidden />
            <p className="min-w-0 text-[13px] text-stone-600">
              Impressão digital (SHA-256), calculada sobre os itens, os estados e as fotos:
              <code className="mt-0.5 block font-mono text-[12px] break-all text-stone-800">{v.fingerprint}</code>
            </p>
          </div>
        )}
        <div className="flex flex-col gap-2 sm:flex-row">
          <a
            href={`/api/inspections/${v.id}/pdf`}
            className="inline-flex items-center justify-center gap-2 rounded-lg bg-brand-700 px-4 py-2.5 text-sm font-semibold text-white hover:bg-brand-800"
          >
            <Download className="size-4" aria-hidden /> Baixar laudo em PDF
          </a>
          {canEdit && v.reopenable && opened === 0 && (
            <Button variant="secondary" onClick={doReopen} loading={reopen.isPending}>
              <RotateCcw className="size-4" aria-hidden /> Reabrir para corrigir
            </Button>
          )}
        </div>
        {technical && canEdit && role && can(role, 'issues.edit') && (toOpen > 0 || opened > 0) && (
          <div className="flex flex-col gap-2 border-t border-stone-100 pt-4 sm:flex-row sm:items-center">
            <p className="flex-1 text-sm text-stone-700">
              {toOpen > 0
                ? `${toOpen} ${toOpen === 1 ? 'problema crítico ou médio ainda não virou' : 'problemas críticos ou médios ainda não viraram'} solicitação. A prioridade vem do risco.`
                : `${opened} ${opened === 1 ? 'solicitação aberta' : 'solicitações abertas'} a partir deste laudo.`}
            </p>
            {toOpen > 0 ? (
              <Button onClick={doOpenIssues} loading={openIssues.isPending}>
                <ClipboardList className="size-4" aria-hidden /> Abrir solicitações
              </Button>
            ) : (
              <Link to="/app/imoveis/$propertyId" params={{ propertyId: v.propertyId }} search={{ aba: 'solicitacoes' }} className="text-sm font-semibold text-brand-700 hover:underline">
                Ver solicitações
              </Link>
            )}
          </div>
        )}
        {v.tenantAck ? (
          <div className="border-t border-stone-100 pt-4 text-sm">
            <p className="font-medium text-stone-900">
              {v.tenantAck.name ?? 'O inquilino'} deu ciência em {formatDate(v.tenantAck.at)}
            </p>
            {v.tenantAck.note && <p className="mt-1 whitespace-pre-line text-stone-600">Ressalvas: {v.tenantAck.note}</p>}
          </div>
        ) : isTenant ? (
          <div className="space-y-3 border-t border-stone-100 pt-4">
            <p className="text-sm text-stone-700">
              Confira os itens e as fotos. Se algo não bate com o que você encontrou, escreva a ressalva antes de dar ciência.
            </p>
            <TextareaField
              label="Ressalvas (opcional)"
              rows={2}
              placeholder="Ex.: o box já estava trincado no canto"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              maxLength={2000}
            />
            <Button onClick={doAck} loading={ack.isPending}>
              Dar ciência
            </Button>
          </div>
        ) : (
          v.leaseId && <p className="border-t border-stone-100 pt-4 text-sm text-stone-500">O inquilino ainda não deu ciência no Zelo.</p>
        )}
      </div>
    </Card>
  );
}

/** Entrada × saída, item por item. O que piorou aparece em destaque. */
function Comparison({ beforeId, after }: { beforeId: string; after: InspectionDetail }) {
  const before = useQuery(inspectionQuery(beforeId));
  const rows = useMemo(() => (before.data ? compareInspections(before.data.items, after.items) : []), [before.data, after.items]);
  if (before.isPending) {
    return (
      <div className="flex justify-center py-10 text-brand-700">
        <Spinner className="size-6" label="Carregando vistoria de entrada" />
      </div>
    );
  }
  if (before.isError) return <Alert tone="error">{errorMessage(before.error)}</Alert>;
  const worse = rows.filter((r) => r.worse).length;
  return (
    <div className="space-y-6">
      <Alert tone={worse ? 'warning' : 'success'}>
        {worse
          ? `${worse} ${worse === 1 ? 'item piorou' : 'itens pioraram'} desde a entrada (${formatIsoDate(before.data.performedOn)}).`
          : `Nada piorou desde a entrada (${formatIsoDate(before.data.performedOn)}).`}
      </Alert>
      {groupByRoom(rows).map((room) => (
        <Card key={room.name}>
          <CardHeader title={room.name} />
          <div className="hidden grid-cols-[1fr_1fr_1fr] gap-3 border-b border-stone-100 px-5 pb-2 text-xs font-semibold tracking-wide text-stone-500 uppercase sm:grid sm:px-6">
            <span>Item</span>
            <span>Entrada</span>
            <span>Saída</span>
          </div>
          <ul className="divide-y divide-stone-100">
            {room.items.map((r) => (
              <ComparisonItem key={`${r.roomName}|${r.label}`} row={r} />
            ))}
          </ul>
        </Card>
      ))}
    </div>
  );
}

function ComparisonItem({ row: r }: { row: ComparisonRow }) {
  const side = (item: InspectionItem | null, label: string) => (
    <div className="min-w-0">
      <p className="mb-1 text-[11px] font-semibold tracking-wide text-stone-400 uppercase sm:hidden">{label}</p>
      {item ? (
        <>
          <ConditionBadge condition={item.condition} />
          {item.notes && <p className="mt-1 text-[13px] text-stone-600">{item.notes}</p>}
          {item.attachments.length > 0 && (
            <div className="mt-1.5">
              <AttachmentGallery attachments={item.attachments} canDelete={false} />
            </div>
          )}
        </>
      ) : (
        <span className="text-[13px] text-stone-400">Não vistoriado</span>
      )}
    </div>
  );
  return (
    <li className={cn('grid gap-3 px-5 py-3.5 sm:grid-cols-[1fr_1fr_1fr] sm:px-6', r.worse && 'bg-red-50/60')}>
      <p className="font-medium text-stone-900">
        {r.label}
        {r.worse && <span className="ml-2 text-xs font-semibold text-red-700">piorou</span>}
      </p>
      <div className="grid grid-cols-2 gap-3 sm:contents">
        {side(r.before, 'Entrada')}
        {side(r.after, 'Saída')}
      </div>
    </li>
  );
}

/** Laudo em andamento: quem assina, o registro e a ART (salvos ao sair do campo). */
function SignatureCard({ inspection: v }: { inspection: InspectionDetail }) {
  const { update } = useInspectionAction(v.id);
  const toast = useToast();
  const [values, setValues] = useState({ inspectorName: v.inspectorName ?? '', technicalRegistry: v.technicalRegistry ?? '', artNumber: v.artNumber ?? '' });
  async function save(key: keyof typeof values) {
    const next = values[key].trim() || null;
    if (next === (v[key] ?? null)) return;
    try {
      await update.mutateAsync({ [key]: next });
    } catch (err) {
      toast.error(errorMessage(err));
    }
  }
  const input =
    'mt-1 block w-full rounded-lg border-0 bg-white px-3 py-2 text-sm ring-1 ring-stone-200 ring-inset placeholder:text-stone-400 focus:ring-2 focus:ring-brand-600';
  const fields: [keyof typeof values, string, string][] = [
    ['inspectorName', 'Responsável técnico', 'Nome de quem assina'],
    ['technicalRegistry', 'Registro', 'CREA-SP 5061234567'],
    ['artNumber', 'ART ou RRT', 'Número (opcional)'],
  ];
  return (
    <Card>
      <CardHeader title="Quem assina o laudo" description="Sai no PDF, com a linha de assinatura." />
      <div className="grid gap-3 px-5 py-4 sm:grid-cols-3 sm:px-6">
        {fields.map(([key, label, placeholder]) => (
          <label key={key} className="block text-[13px] font-medium text-stone-700">
            {label}
            <input
              value={values[key]}
              onChange={(e) => setValues((s) => ({ ...s, [key]: e.target.value }))}
              onBlur={() => void save(key)}
              placeholder={placeholder}
              maxLength={key === 'inspectorName' ? 120 : key === 'technicalRegistry' ? 40 : 60}
              className={input}
            />
          </label>
        ))}
      </div>
    </Card>
  );
}
