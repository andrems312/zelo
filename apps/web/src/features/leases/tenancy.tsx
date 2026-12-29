import { useState } from 'react';
import { Link } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import { ArrowLeft, Check, KeyRound, MapPin } from 'lucide-react';
import {
  ADJUSTMENT_INDEXES,
  CATEGORIES,
  GUARANTEE_KINDS,
  formatAddress,
  formatMoney,
  monthLabel,
  todayIn,
  type PropertySummary,
} from '@zelo/shared';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Field, TextareaField } from '@/components/ui/field';
import { Alert, Card, CardHeader } from '@/components/ui/misc';
import { useToast } from '@/components/ui/toast';
import { useCompleteTask } from '@/features/properties/queries';
import { Spinner } from '@/components/ui/spinner';
import { DueBadge, formatIsoDate } from '@/features/properties/ui';
import { BuildingTab } from '@/features/buildings/building-tab';
import { unitBuildingQuery } from '@/features/buildings/queries';
import { IssuesTab } from '@/features/issues/issues-tab';
import { EquipmentTab } from '@/features/records/equipment-tab';
import { RoomsTab } from '@/features/rooms/rooms-tab';
import { errorMessage } from '@/lib/api';
import { cn } from '@/lib/cn';
import { InspectionList, RentBadge, leasePeriod } from './lease-tab';
import { tenancyQuery } from './queries';

type TenantTab = 'locacao' | 'solicitacoes' | 'ambientes' | 'equipamentos' | 'edificio';
const TABS: [TenantTab, string][] = [
  ['locacao', 'Minha locação'],
  ['solicitacoes', 'Solicitações'],
  ['ambientes', 'Ambientes'],
  ['equipamentos', 'Manual do imóvel'],
  ['edificio', 'Edifício'],
];

/**
 * O imóvel para quem mora de aluguel: o contrato, o que fica com ele, as vistorias, as
 * solicitações que abriu e o manual (ambientes e equipamentos). Nada do financeiro do dono.
 */
export function TenantPropertyPage({ property: p, tab: requested }: { property: PropertySummary; tab: string | undefined }) {
  // A aba Edifício só aparece se o dono já ligou a unidade: ligar fica com ele.
  const building = useQuery({ ...unitBuildingQuery(p.id), enabled: p.kind !== 'building' });
  const tabs = TABS.filter(([k]) => k !== 'edificio' || building.data?.linked);
  const tab: TenantTab = tabs.some(([k]) => k === requested) ? (requested as TenantTab) : 'locacao';
  return (
    <>
      <Link to="/app/imoveis" className="mb-4 inline-flex items-center gap-1.5 text-sm font-medium text-stone-600 hover:text-stone-900">
        <ArrowLeft className="size-4" aria-hidden /> Imóveis
      </Link>
      <div className="mb-6">
        <h1 className="truncate text-2xl font-bold tracking-tight text-stone-900 sm:text-[28px]">{p.name}</h1>
        <p className="mt-1 flex flex-wrap items-center gap-x-2 text-sm text-stone-600">
          <span className="inline-flex items-center gap-1">
            <KeyRound className="size-3.5" aria-hidden /> Você mora aqui de aluguel
          </span>
          {(p.identity.street || p.city) && (
            <span className="inline-flex min-w-0 items-center gap-1">
              <MapPin className="size-3.5 shrink-0" aria-hidden />
              <span className="truncate">{[formatAddress(p.identity), [p.city, p.state].filter(Boolean).join('/')].filter(Boolean).join(' · ')}</span>
            </span>
          )}
        </p>
      </div>
      <nav
        className="-mx-4 mb-6 flex gap-1 overflow-x-auto border-b border-stone-200 px-4 [scrollbar-width:none] sm:mx-0 sm:px-0"
        aria-label="Seções do imóvel"
      >
        {tabs.map(([key, label]) => (
          <Link
            key={key}
            to="/app/imoveis/$propertyId"
            params={{ propertyId: p.id }}
            search={(s) => ({ ...s, aba: key, abrir: undefined })}
            replace
            aria-current={tab === key ? 'page' : undefined}
            className={cn(
              '-mb-px shrink-0 border-b-2 px-3 py-2.5 text-sm font-semibold whitespace-nowrap transition-colors',
              tab === key ? 'border-brand-600 text-brand-800' : 'border-transparent text-stone-500 hover:text-stone-800',
            )}
          >
            {label}
          </Link>
        ))}
      </nav>
      {tab === 'locacao' && <TenancyTab propertyId={p.id} />}
      {tab === 'solicitacoes' && <IssuesTab propertyId={p.id} canEdit />}
      {tab === 'ambientes' && <RoomsTab propertyId={p.id} kind={p.kind} features={p.features} canEdit={false} />}
      {tab === 'equipamentos' && <EquipmentTab propertyId={p.id} canEdit={false} />}
      {tab === 'edificio' && <BuildingTab propertyId={p.id} canLink={false} />}
    </>
  );
}

/**
 * O inquilino marca como feita uma tarefa que o contrato passou para ele: só a data e uma
 * observação. O serviço entra no histórico do proprietário, que vê quem registrou.
 */
function TenantDone({ taskId, title, today }: { taskId: string; title: string; today: string }) {
  const toast = useToast();
  const complete = useCompleteTask();
  const [open, setOpen] = useState(false);
  const [doneOn, setDoneOn] = useState(today);
  const [notes, setNotes] = useState('');
  return (
    <>
      <Button variant="secondary" size="sm" onClick={() => setOpen(true)} aria-label={`Marcar “${title}” como feita`}>
        <Check className="size-4" aria-hidden /> Feita
      </Button>
      <Dialog
        open={open}
        onOpenChange={setOpen}
        title={title}
        description="Registre quando você fez. O proprietário vê no histórico do imóvel."
      >
        <form
          className="space-y-4"
          onSubmit={async (e) => {
            e.preventDefault();
            try {
              await complete.mutateAsync({ taskId, doneOn, notes: notes.trim() || undefined });
              toast.success('Registrado. Obrigado!');
              setOpen(false);
              setNotes('');
            } catch (err) {
              toast.error(errorMessage(err));
            }
          }}
        >
          <Field label="Quando" type="date" max={today} value={doneOn} onChange={(e) => setDoneOn(e.target.value)} required />
          <TextareaField
            label="Observação (opcional)"
            rows={3}
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder="Ex.: filtro lavado e recolocado."
          />
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" onClick={() => setOpen(false)}>
              Cancelar
            </Button>
            <Button type="submit" loading={complete.isPending}>
              Registrar
            </Button>
          </div>
        </form>
      </Dialog>
    </>
  );
}

function TenancyTab({ propertyId }: { propertyId: string }) {
  const query = useQuery(tenancyQuery(propertyId));
  const [allMonths, setAllMonths] = useState(false);
  const today = todayIn();

  if (query.isPending) {
    return (
      <div className="flex justify-center py-16 text-brand-700">
        <Spinner className="size-6" label="Carregando sua locação" />
      </div>
    );
  }
  if (query.isError) return <Alert tone="error">{errorMessage(query.error)}</Alert>;
  if (!query.data) {
    return (
      <Alert tone="info" title="Nenhuma locação em vigor">
        O contrato deste imóvel não está mais ativo. Fale com o proprietário se achar que é um engano.
      </Alert>
    );
  }

  const { lease: l, tasks, inspections } = query.data;
  const months = allMonths ? l.months : l.months.slice(0, 6);
  const toAck = inspections.filter((i) => !i.tenantAck);

  return (
    <div className="space-y-6">
      {toAck.length > 0 && (
        <Alert tone="warning" title={toAck.length === 1 ? 'Uma vistoria espera a sua ciência' : `${toAck.length} vistorias esperam a sua ciência`}>
          Confira os itens e as fotos e registre suas ressalvas, se houver. É a sua garantia na hora de devolver o imóvel.
        </Alert>
      )}
      <Card>
        <div className="px-5 py-5 sm:px-6">
          <p className="text-[13px] font-medium text-stone-500">Seu contrato</p>
          <p className="mt-0.5 text-sm text-stone-700">{leasePeriod({ ...l, endedOn: null })}</p>
          <dl className="mt-4 grid gap-x-6 gap-y-3 text-sm sm:grid-cols-3">
            <div>
              <dt className="text-stone-500">Aluguel</dt>
              <dd className="mt-0.5 font-semibold text-stone-900">{formatMoney(l.rentCents)} por mês</dd>
              <dd className="text-[13px] text-stone-500">vence todo dia {Number(l.firstDueOn.slice(8, 10))}</dd>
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
              <dd className="mt-0.5 text-stone-800">{GUARANTEE_KINDS[l.guaranteeKind]}</dd>
            </div>
          </dl>
        </div>
      </Card>

      <Card>
        <CardHeader title="O que fica com você" description="Combinado com o proprietário, conforme o contrato. O resto da manutenção é com ele." />
        {tasks.length === 0 ? (
          <p className="px-5 pb-5 text-sm text-stone-500 sm:px-6">Nenhuma tarefa de manutenção foi passada para você.</p>
        ) : (
          <ul className="divide-y divide-stone-100">
            {tasks.map((t) => (
              <li key={t.id} className="flex flex-wrap items-center gap-x-3 gap-y-2 px-5 py-3 sm:px-6">
                {/* No celular o texto ocupa a linha; o prazo e o botão vêm embaixo. */}
                <span className="min-w-0 basis-full sm:basis-0 sm:flex-1">
                  <span className="block font-medium text-stone-900">{t.title}</span>
                  <span className="block text-[13px] text-stone-500">
                    {CATEGORIES[t.category]}
                    {t.description && ` · ${t.description}`}
                  </span>
                </span>
                <DueBadge date={t.nextDueDate} status={t.status} today={today} />
                <span className="flex-1 sm:hidden" aria-hidden />
                <TenantDone taskId={t.id} title={t.title} today={today} />
              </li>
            ))}
          </ul>
        )}
      </Card>

      <Card>
        <CardHeader title="Vistorias" description="As vistorias finalizadas do seu contrato, com fotos e o laudo em PDF." />
        {inspections.length === 0 ? (
          <p className="px-5 pb-5 text-sm text-stone-500 sm:px-6">Nenhuma vistoria finalizada ainda.</p>
        ) : (
          <InspectionList inspections={inspections} />
        )}
      </Card>

      <Card>
        <CardHeader title="Aluguéis" description="O que o proprietário marcou como recebido. O Zelo não faz cobrança." />
        {l.months.length === 0 ? (
          <p className="px-5 pb-5 text-sm text-stone-500 sm:px-6">O primeiro vencimento é em {formatIsoDate(l.firstDueOn)}.</p>
        ) : (
          <ul className="divide-y divide-stone-100">
            {months.map((m) => (
              <li key={m.month} className="flex items-center gap-3 px-5 py-3 sm:px-6">
                <span className="min-w-0 flex-1">
                  <span className="block font-medium text-stone-900 first-letter:uppercase">{monthLabel(m.month)}</span>
                  <span className="block text-[13px] text-stone-500">
                    {m.received ? `Recebido em ${formatIsoDate(m.received.receivedOn)}` : `Vence ${formatIsoDate(m.dueOn)}`}
                  </span>
                </span>
                <RentBadge status={m.status} tenant />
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
    </div>
  );
}
