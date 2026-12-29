import { useState } from 'react';
import { Link } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import {
  CheckCircle2,
  ChevronRight,
  ClipboardCheck,
  FileText,
  KeyRound,
  Mail,
  Pencil,
  Plus,
  TrendingUp,
  Undo2,
  UserCheck,
  Users,
} from 'lucide-react';
import {
  ADJUSTMENT_INDEXES,
  GUARANTEE_KINDS,
  LEASE_STATUSES,
  inspectionTitle,
  can,
  formatMoney,
  monthLabel,
  type InspectionKind,
  type InspectionSummary,
  type Lease,
  type LeaseDetail,
  type MemberRole,
  type RentMonth,
} from '@zelo/shared';
import { Button } from '@/components/ui/button';
import { Alert, Card, CardHeader } from '@/components/ui/misc';
import { Spinner } from '@/components/ui/spinner';
import { useToast } from '@/components/ui/toast';
import { propertyTasksQuery } from '@/features/properties/queries';
import { EmptyState, formatIsoDate } from '@/features/properties/ui';
import { errorMessage } from '@/lib/api';
import { cn } from '@/lib/cn';
import {
  AdjustRentDialog,
  EndLeaseDialog,
  InviteTenantDialog,
  LeaseDialog,
  NewInspectionDialog,
  ReceiveRentDialog,
  TenantDutiesDialog,
} from './forms';
import { leaseQuery, leasesQuery, useLeaseAction } from './queries';

type DialogState =
  | { kind: 'lease'; lease?: Lease }
  | { kind: 'receive'; month: RentMonth }
  | { kind: 'adjust' | 'end' | 'invite' | 'duties' }
  | { kind: 'inspection'; inspectionKind: InspectionKind }
  | null;

const RENT_STYLE: Record<RentMonth['status'], string> = {
  received: 'bg-brand-50 text-brand-800 ring-brand-200',
  pending: 'bg-stone-100 text-stone-600 ring-stone-200',
  overdue: 'bg-amber-50 text-amber-900 ring-amber-200',
};
const RENT_LABEL: Record<RentMonth['status'], string> = { received: 'Recebido', pending: 'A vencer', overdue: 'Não marcado' };

export function RentBadge({ status, tenant = false }: { status: RentMonth['status']; tenant?: boolean }) {
  return (
    <span className={cn('inline-flex shrink-0 items-center rounded-full px-2 py-0.5 text-xs font-semibold ring-1 ring-inset', RENT_STYLE[status])}>
      {tenant && status === 'overdue' ? 'Sem confirmação' : RENT_LABEL[status]}
    </span>
  );
}

export function leasePeriod(l: Pick<Lease, 'startsOn' | 'endsOn' | 'endedOn' | 'status'>) {
  if (l.status === 'ended') return `${formatIsoDate(l.startsOn)} a ${formatIsoDate(l.endedOn ?? l.endsOn ?? l.startsOn)}`;
  return `Desde ${formatIsoDate(l.startsOn)}${l.endsOn ? ` · prazo até ${formatIsoDate(l.endsOn)}` : ''}`;
}

/** Aba Locação do imóvel: o contrato em vigor, os aluguéis, as vistorias e quem cuida do quê. */
export function LeaseTab({ propertyId, role }: { propertyId: string; role: MemberRole }) {
  const list = useQuery(leasesQuery(propertyId));
  const [selected, setSelected] = useState<string | null>(null);
  const [dialog, setDialog] = useState<DialogState>(null);
  const canEdit = can(role, 'leases.edit');

  if (list.isPending) {
    return (
      <div className="flex justify-center py-16 text-brand-700">
        <Spinner className="size-6" label="Carregando locação" />
      </div>
    );
  }
  if (list.isError) return <Alert tone="error">{errorMessage(list.error)}</Alert>;

  const active = list.data.find((l) => l.status === 'active');
  const shownId = selected ?? active?.id ?? list.data[0]?.id ?? null;
  const past = list.data.filter((l) => l.status === 'ended');

  return (
    <>
      {list.data.length === 0 ? (
        <Card>
          <EmptyState
            icon={KeyRound}
            title="Alugou o imóvel? Guarde a locação aqui"
            action={
              canEdit && (
                <Button onClick={() => setDialog({ kind: 'lease' })}>
                  <Plus className="size-4" aria-hidden /> Cadastrar contrato
                </Button>
              )
            }
          >
            Contrato, reajuste e garantia, os aluguéis que você recebeu, as vistorias de entrada e saída com fotos e o que fica com o
            inquilino. O Zelo não cobra o aluguel: você marca cada mês recebido e ele entra no financeiro.
          </EmptyState>
        </Card>
      ) : (
        <div className="space-y-6">
          {!active && canEdit && (
            <Alert
              tone="info"
              title="Nenhuma locação em vigor"
              action={
                <Button size="sm" onClick={() => setDialog({ kind: 'lease' })}>
                  <Plus className="size-4" aria-hidden /> Novo contrato
                </Button>
              }
            >
              Os contratos anteriores ficam guardados abaixo.
            </Alert>
          )}
          {shownId && <LeaseView id={shownId} role={role} propertyId={propertyId} onDialog={setDialog} />}
          {past.length > 0 && (
            <Card>
              <CardHeader title="Locações anteriores" />
              <ul className="divide-y divide-stone-100">
                {past.map((l) => (
                  <li key={l.id}>
                    <button
                      type="button"
                      onClick={() => setSelected(l.id === shownId ? null : l.id)}
                      aria-current={l.id === shownId ? 'true' : undefined}
                      className={cn(
                        'flex w-full items-center gap-3 px-5 py-3 text-left hover:bg-stone-50 sm:px-6',
                        l.id === shownId && 'bg-brand-50/60',
                      )}
                    >
                      <span className="min-w-0 flex-1">
                        <span className="block font-medium text-stone-900">{l.tenantName}</span>
                        <span className="block text-[13px] text-stone-500">{leasePeriod(l)}</span>
                      </span>
                      <span className="shrink-0 text-[13px] text-stone-500">{formatMoney(l.rent.receivedCents)} recebidos</span>
                      <ChevronRight className="size-4 shrink-0 text-stone-400" aria-hidden />
                    </button>
                  </li>
                ))}
              </ul>
            </Card>
          )}
        </div>
      )}
      <Dialogs propertyId={propertyId} leaseId={shownId} dialog={dialog} onClose={() => setDialog(null)} />
    </>
  );
}

function Dialogs({
  propertyId,
  leaseId,
  dialog,
  onClose,
}: {
  propertyId: string;
  leaseId: string | null;
  dialog: DialogState;
  onClose: () => void;
}) {
  const lease = useQuery({ ...leaseQuery(leaseId ?? ''), enabled: Boolean(leaseId) });
  if (!dialog) return null;
  if (dialog.kind === 'lease') return <LeaseDialog propertyId={propertyId} lease={dialog.lease} onClose={onClose} />;
  if (dialog.kind === 'duties') return <TenantDutiesDialog propertyId={propertyId} onClose={onClose} />;
  if (dialog.kind === 'inspection') {
    return (
      <NewInspectionDialog
        propertyId={propertyId}
        lease={lease.data?.status === 'active' ? lease.data : null}
        defaultKind={dialog.inspectionKind}
        onClose={onClose}
      />
    );
  }
  const l = lease.data;
  if (!l) return null;
  if (dialog.kind === 'receive') return <ReceiveRentDialog lease={l} month={dialog.month} onClose={onClose} />;
  if (dialog.kind === 'adjust') return <AdjustRentDialog lease={l} onClose={onClose} />;
  if (dialog.kind === 'end') return <EndLeaseDialog lease={l} onClose={onClose} />;
  return <InviteTenantDialog lease={l} onClose={onClose} />;
}

function LeaseView({
  id,
  role,
  propertyId,
  onDialog,
}: {
  id: string;
  role: MemberRole;
  propertyId: string;
  onDialog: (d: DialogState) => void;
}) {
  const query = useQuery(leaseQuery(id));
  const tasks = useQuery(propertyTasksQuery(propertyId));
  const toast = useToast();
  const actions = useLeaseAction(id);
  const [allMonths, setAllMonths] = useState(false);

  if (query.isPending) {
    return (
      <div className="flex justify-center py-10 text-brand-700">
        <Spinner className="size-6" label="Carregando contrato" />
      </div>
    );
  }
  if (query.isError) return <Alert tone="error">{errorMessage(query.error)}</Alert>;

  const l = query.data;
  const isActive = l.status === 'active';
  const canEdit = can(role, 'leases.edit') && isActive;
  const canInvite = can(role, 'members.manage') && isActive;
  const canInspect = can(role, 'inspections.edit');
  const tenantTasks = (tasks.data ?? []).filter((t) => t.tenantDuty);
  const months = allMonths ? l.months : l.months.slice(0, 6);
  const hasEntry = l.inspections.some((i) => i.kind === 'move_in');

  async function undo(m: RentMonth) {
    if (!window.confirm(`Desfazer o recebimento de ${monthLabel(m.month)}? A entrada sai do financeiro.`)) return;
    try {
      await actions.unreceive.mutateAsync(m.month);
      toast.success('Recebimento desfeito.');
    } catch (err) {
      toast.error(errorMessage(err));
    }
  }

  async function remove() {
    if (!window.confirm('Excluir este contrato cadastrado por engano? Não dá para desfazer.')) return;
    try {
      await actions.remove.mutateAsync();
      toast.success('Contrato excluído.');
    } catch (err) {
      toast.error(errorMessage(err));
    }
  }

  return (
    <div className="space-y-6">
      <Card>
        <div className="px-5 py-5 sm:px-6">
          <div className="flex flex-wrap items-start gap-3">
            <div className="min-w-0 flex-1">
              <p className="text-[13px] font-medium text-stone-500">{isActive ? 'Locação em vigor' : LEASE_STATUSES[l.status]}</p>
              <h2 className="mt-0.5 text-xl font-bold tracking-tight text-stone-900">{l.tenantName}</h2>
              <p className="mt-1 text-sm text-stone-600">{leasePeriod(l)}</p>
            </div>
            {canEdit && (
              <Button variant="secondary" size="sm" onClick={() => onDialog({ kind: 'lease', lease: l })}>
                <Pencil className="size-4" aria-hidden /> Editar
              </Button>
            )}
          </div>
          <dl className="mt-4 grid gap-x-6 gap-y-3 text-sm sm:grid-cols-3">
            <div>
              <dt className="text-stone-500">Aluguel</dt>
              <dd className="mt-0.5 font-semibold text-stone-900">{formatMoney(l.rentCents)} por mês</dd>
            </div>
            <div>
              <dt className="text-stone-500">Reajuste</dt>
              <dd className="mt-0.5 text-stone-800">
                {ADJUSTMENT_INDEXES[l.adjustmentIndex]}
                {l.nextAdjustmentOn && <span className="block text-[13px] text-stone-500">próximo em {formatIsoDate(l.nextAdjustmentOn)}</span>}
              </dd>
            </div>
            <div>
              <dt className="text-stone-500">Garantia</dt>
              <dd className="mt-0.5 text-stone-800">
                {GUARANTEE_KINDS[l.guaranteeKind]}
                {l.guaranteeCents ? ` · ${formatMoney(l.guaranteeCents)}` : ''}
                {l.guaranteeNotes && <span className="block text-[13px] text-stone-500">{l.guaranteeNotes}</span>}
              </dd>
            </div>
          </dl>
          {l.contractDocument && (
            <Link
              to="/app/imoveis/$propertyId"
              params={{ propertyId }}
              search={{ aba: 'documentos' }}
              className="mt-4 inline-flex items-center gap-1.5 text-sm font-semibold text-brand-700 hover:underline"
            >
              <FileText className="size-4" aria-hidden /> {l.contractDocument.title}
            </Link>
          )}
          {l.endReason && <p className="mt-3 text-sm text-stone-600">Motivo do encerramento: {l.endReason}</p>}
          {l.notes && <p className="mt-3 text-sm whitespace-pre-line text-stone-600">{l.notes}</p>}
          {canEdit && (
            <div className="mt-5 grid grid-cols-2 gap-2 sm:flex sm:flex-wrap">
              {l.adjustmentIndex !== 'none' && (
                <Button variant="secondary" size="sm" onClick={() => onDialog({ kind: 'adjust' })}>
                  <TrendingUp className="size-4" aria-hidden /> Reajustar
                </Button>
              )}
              <Button variant="secondary" size="sm" onClick={() => onDialog({ kind: 'end' })}>
                Encerrar locação
              </Button>
            </div>
          )}
        </div>
        {isActive && (
          <div className="flex flex-wrap items-center gap-3 border-t border-stone-100 px-5 py-3.5 text-sm sm:px-6">
            {l.access.status === 'active' ? (
              <span className="inline-flex items-center gap-1.5 text-stone-700">
                <UserCheck className="size-4 text-brand-700" aria-hidden />
                {l.access.name ?? l.tenantName} usa o Zelo ({l.access.email})
              </span>
            ) : l.access.status === 'invited' ? (
              <span className="inline-flex items-center gap-1.5 text-stone-700">
                <Mail className="size-4 text-stone-500" aria-hidden /> Convite enviado para {l.access.email}
              </span>
            ) : (
              <span className="text-stone-600">O inquilino ainda não está no Zelo.</span>
            )}
            {canInvite && l.access.status !== 'active' && (
              <Button variant="ghost" size="sm" className="ml-auto" onClick={() => onDialog({ kind: 'invite' })}>
                <Users className="size-4" aria-hidden /> {l.access.status === 'invited' ? 'Reenviar convite' : 'Convidar inquilino'}
              </Button>
            )}
          </div>
        )}
      </Card>

      {l.rent.overdueMonths > 0 && (
        <Alert tone="warning" title={l.rent.overdueMonths === 1 ? '1 aluguel sem recebimento marcado' : `${l.rent.overdueMonths} aluguéis sem recebimento marcado`}>
          {formatMoney(l.rent.overdueCents)} vencidos. Se já recebeu, marque abaixo; se não, combine com o inquilino.
        </Alert>
      )}

      <Card>
        <CardHeader
          title="Aluguéis"
          description={`${formatMoney(l.rent.receivedCents)} recebidos${l.status === 'active' ? '. O Zelo não cobra: você marca o que recebeu.' : '.'}`}
        />
        {l.months.length === 0 ? (
          <p className="px-5 pb-5 text-sm text-stone-500 sm:px-6">O primeiro vencimento é em {formatIsoDate(l.firstDueOn)}.</p>
        ) : (
          <ul className="divide-y divide-stone-100" aria-label="Aluguéis por mês">
            {months.map((m) => (
              <li key={m.month} className="flex flex-wrap items-center gap-x-3 gap-y-2 px-5 py-3 sm:px-6">
                <span className="min-w-0 flex-1">
                  <span className="block font-medium text-stone-900 first-letter:uppercase">{monthLabel(m.month)}</span>
                  <span className="block text-[13px] text-stone-500">
                    {m.received
                      ? `${formatMoney(m.received.amountCents)} em ${formatIsoDate(m.received.receivedOn)}`
                      : `${formatMoney(m.expectedCents)} · vence ${formatIsoDate(m.dueOn)}`}
                  </span>
                </span>
                <RentBadge status={m.status} />
                {can(role, 'leases.edit') &&
                  (m.received ? (
                    <button
                      type="button"
                      onClick={() => undo(m)}
                      className="rounded-md p-1.5 text-stone-400 hover:bg-stone-100 hover:text-stone-700"
                      aria-label={`Desfazer recebimento de ${monthLabel(m.month)}`}
                      title="Desfazer"
                    >
                      <Undo2 className="size-4" />
                    </button>
                  ) : (
                    <Button
                      size="sm"
                      variant={m.status === 'overdue' ? 'primary' : 'secondary'}
                      className="w-full sm:w-auto"
                      onClick={() => onDialog({ kind: 'receive', month: m })}
                    >
                      <CheckCircle2 className="size-4" aria-hidden /> Marcar recebido
                    </Button>
                  ))}
              </li>
            ))}
          </ul>
        )}
        {l.months.length > 6 && (
          <div className="border-t border-stone-100 px-5 py-3 sm:px-6">
            <button type="button" onClick={() => setAllMonths((v) => !v)} className="text-sm font-semibold text-brand-700 hover:underline">
              {allMonths ? 'Mostrar só os recentes' : `Ver os ${l.months.length} meses`}
            </button>
          </div>
        )}
      </Card>

      <Card>
        <CardHeader
          title="Vistorias"
          description="Ambiente por ambiente, com fotos. A de saída compara item por item com a de entrada."
          action={
            canInspect &&
            isActive && (
              <Button size="sm" variant="secondary" onClick={() => onDialog({ kind: 'inspection', inspectionKind: hasEntry ? 'move_out' : 'move_in' })}>
                <Plus className="size-4" aria-hidden /> {hasEntry ? 'Vistoria de saída' : 'Vistoria de entrada'}
              </Button>
            )
          }
        />
        {l.inspections.length === 0 ? (
          <p className="px-5 pb-5 text-sm text-stone-500 sm:px-6">
            Nenhuma vistoria ainda. A de entrada, com fotos, protege você e o inquilino na devolução do imóvel.
          </p>
        ) : (
          <InspectionList inspections={l.inspections} />
        )}
      </Card>

      {isActive && (
        <Card>
          <CardHeader
            title="Quem cuida do quê"
            description="As tarefas do plano que ficam com o inquilino durante a locação. Ele vê só essas e recebe os lembretes delas."
            action={
              can(role, 'leases.edit') && (
                <Button size="sm" variant="secondary" onClick={() => onDialog({ kind: 'duties' })}>
                  Definir
                </Button>
              )
            }
          />
          <div className="px-5 pb-5 sm:px-6">
            {tenantTasks.length === 0 ? (
              <p className="text-sm text-stone-500">Todas as tarefas estão com você.</p>
            ) : (
              <ul className="flex flex-wrap gap-1.5">
                {tenantTasks.map((t) => (
                  <li key={t.id} className="rounded-full bg-stone-100 px-3 py-1 text-[13px] font-medium text-stone-700">
                    {t.title}
                  </li>
                ))}
              </ul>
            )}
          </div>
        </Card>
      )}

      {can(role, 'leases.edit') && l.rent.receivedCents === 0 && !l.inspections.some((i) => i.status === 'done') && (
        <div className="text-right">
          <button type="button" onClick={remove} className="text-sm font-medium text-red-700 hover:underline">
            Excluir contrato cadastrado por engano
          </button>
        </div>
      )}
    </div>
  );
}

export function InspectionStatusLine({ inspection: i }: { inspection: InspectionSummary }) {
  if (i.status === 'draft') return <>Em andamento · {i.filledCount} de {i.itemCount} itens avaliados</>;
  if (i.kind === 'technical') {
    const { critical, medium, minimal } = i.riskCounts;
    const total = critical + medium + minimal;
    return (
      <>
        Laudo finalizado · {total === 0 ? 'nenhum problema' : `${critical} crítico, ${medium} médio, ${minimal} mínimo`}
        {i.technicalRegistry ? ` · ${i.technicalRegistry}` : ''}
      </>
    );
  }
  return (
    <>
      Finalizada · {i.itemCount} itens{i.problemCount > 0 ? `, ${i.problemCount} com problema` : ''} · {i.photoCount}{' '}
      {i.photoCount === 1 ? 'foto' : 'fotos'}
      {i.tenantAck ? ' · ciente o inquilino' : ''}
    </>
  );
}

export function InspectionList({ inspections }: { inspections: InspectionSummary[] }) {
  return (
    <ul className="divide-y divide-stone-100" aria-label="Vistorias">
      {inspections.map((i) => (
        <li key={i.id}>
          <Link
            to="/app/vistorias/$inspectionId"
            params={{ inspectionId: i.id }}
            className="flex items-center gap-3 px-5 py-3 hover:bg-stone-50 sm:px-6"
          >
            <ClipboardCheck className={cn('size-5 shrink-0', i.status === 'done' ? 'text-brand-700' : 'text-stone-400')} aria-hidden />
            <span className="min-w-0 flex-1">
              <span className="block font-medium text-stone-900">
                {inspectionTitle(i.kind)} · {formatIsoDate(i.performedOn)}
              </span>
              <span className="block text-[13px] text-stone-500">
                <InspectionStatusLine inspection={i} />
              </span>
            </span>
            <ChevronRight className="size-4 shrink-0 text-stone-400" aria-hidden />
          </Link>
        </li>
      ))}
    </ul>
  );
}

