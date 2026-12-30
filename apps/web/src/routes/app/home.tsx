import { useState } from 'react';
import { Link } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import {
  AlertTriangle,
  CalendarClock,
  CalendarDays,
  CheckCircle2,
  ChevronRight,
  FileText,
  Home,
  Plus,
  ShieldAlert,
  type LucideIcon,
} from 'lucide-react';
import { DOCUMENT_TYPES, documentValidity, type AgendaItem, type OpenIssueItem } from '@zelo/shared';
import { buttonClass } from '@/components/ui/button';
import { Alert, Card, CardHeader, PageHeader } from '@/components/ui/misc';
import { Spinner } from '@/components/ui/spinner';
import { useCurrentUser } from '@/features/auth/queries';
import { VerifyEmailBanner } from '@/features/auth/verify-banner';
import { overviewQuery } from '@/features/properties/queries';
import { TaskDialog } from '@/features/properties/task-dialog';
import { GettingStarted } from '@/features/onboarding/getting-started';
import { CategoryIcon, DueBadge, EmptyState, formatIsoDate } from '@/features/properties/ui';
import { WarrantyBadge } from '@/features/records/warranty';
import { ValidityBadge } from '@/features/documents/documents-tab';
import { IssueStatusBadge, PriorityBadge, scheduleText } from '@/features/issues/ui';
import { errorMessage } from '@/lib/api';
import { cn } from '@/lib/cn';

function greeting() {
  const h = new Date().getHours();
  if (h < 12) return 'Bom dia';
  if (h < 18) return 'Boa tarde';
  return 'Boa noite';
}

export function HomePage() {
  const user = useCurrentUser();
  const overview = useQuery(overviewQuery);
  const [openTask, setOpenTask] = useState<{ id: string; mode: 'view' | 'complete' } | null>(null);
  const firstName = user.name.split(' ')[0];

  return (
    <>
      <PageHeader title={`${greeting()}, ${firstName}`} description="Veja o que seu imóvel precisa agora." />
      <VerifyEmailBanner />

      {overview.isPending ? (
        <div className="flex justify-center py-16 text-brand-700">
          <Spinner className="size-6" label="Carregando resumo" />
        </div>
      ) : overview.isError ? (
        <Alert tone="error">{errorMessage(overview.error)}</Alert>
      ) : overview.data.propertyCount === 0 ? (
        <Card>
          <EmptyState
            icon={Home}
            title="Comece cadastrando seu imóvel"
            action={
              <Link to="/app/imoveis/novo" className={buttonClass({ size: 'lg' })}>
                <Plus className="size-4" aria-hidden /> Cadastrar imóvel
              </Link>
            }
          >
            Em 2 minutos você conta o que existe na sua casa e recebe um plano de manutenção sob medida, com lembretes
            na hora certa.
          </EmptyState>
        </Card>
      ) : (
        <div className="space-y-6">
          <GettingStarted />
          <div className="grid grid-cols-3 gap-3 sm:gap-4">
            <Stat
              icon={AlertTriangle}
              label="Atrasadas"
              value={overview.data.totals.overdue}
              tone={overview.data.totals.overdue > 0 ? 'red' : 'neutral'}
            />
            <Stat icon={CalendarClock} label="Nos próximos 7 dias" value={overview.data.totals.next7} tone="amber" />
            <Stat icon={CalendarDays} label="Nos próximos 30 dias" value={overview.data.totals.next30} tone="neutral" />
          </div>

          {overview.data.overdue.length === 0 && overview.data.upcoming.length === 0 && overview.data.issues.length === 0 ? (
            <Card>
              <EmptyState icon={CheckCircle2} title="Tudo em dia!">
                Nenhuma solicitação em andamento e nenhuma manutenção atrasada nem prevista para os próximos 30 dias.
              </EmptyState>
            </Card>
          ) : (
            <Card>
              <CardHeader
                title="O que fazer agora"
                description={
                  overview.data.issues.length > 0
                    ? 'Solicitações em andamento e manutenções atrasadas e dos próximos 30 dias, em todos os seus imóveis.'
                    : 'Manutenções atrasadas e dos próximos 30 dias, em todos os seus imóveis.'
                }
                action={
                  <Link to="/app/agenda" className="text-sm font-semibold text-brand-700 hover:underline">
                    Ver agenda
                  </Link>
                }
              />
              <ul className="divide-y divide-stone-100">
                {overview.data.issues.slice(0, 5).map((issue) => (
                  <IssueRow
                    key={issue.id}
                    issue={issue}
                    today={overview.data.today}
                    showProperty={overview.data.propertyCount > 1}
                  />
                ))}
                {overview.data.totals.issues > 5 && (
                  <li className="px-4 py-2.5 text-sm text-stone-500 sm:px-6">
                    E mais {overview.data.totals.issues - 5}{' '}
                    {overview.data.totals.issues - 5 === 1 ? 'solicitação' : 'solicitações'} em andamento.{' '}
                    <Link to="/app/solicitacoes" className="font-semibold text-brand-700 hover:underline">
                      Ver todas
                    </Link>
                  </li>
                )}
                {[...overview.data.overdue, ...overview.data.upcoming].slice(0, 12).map((item) => (
                  <AgendaRow
                    key={item.taskId}
                    item={item}
                    today={overview.data.today}
                    showProperty={overview.data.propertyCount > 1}
                    onOpen={() => setOpenTask({ id: item.taskId, mode: 'view' })}
                    onComplete={() => setOpenTask({ id: item.taskId, mode: 'complete' })}
                  />
                ))}
              </ul>
            </Card>
          )}

          {overview.data.documents.length > 0 && (
            <Card>
              <CardHeader
                title="Documentos para renovar"
                description="Renovar AVCB, seguro ou laudo costuma levar semanas. Comece antes do vencimento."
              />
              <ul className="divide-y divide-stone-100">
                {overview.data.documents.map((d) => {
                  const typeLabel = DOCUMENT_TYPES[d.type];
                  const detail = [typeLabel !== d.title && typeLabel, overview.data.propertyCount > 1 && d.propertyName]
                    .filter(Boolean)
                    .join(' · ');
                  return (
                    <li key={d.id}>
                      <Link
                        to="/app/imoveis/$propertyId"
                        params={{ propertyId: d.propertyId }}
                        search={{ aba: 'documentos' }}
                        className="flex items-center gap-3 px-4 py-3.5 hover:bg-stone-50/70 sm:px-6"
                      >
                        <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-stone-100 text-stone-600">
                          <FileText className="size-5" aria-hidden />
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="block truncate font-medium text-stone-900">{d.title}</span>
                          {detail && <span className="mt-0.5 block truncate text-sm text-stone-500">{detail}</span>}
                        </span>
                        <ValidityBadge
                          doc={{ validity: documentValidity(d.expiresOn, overview.data.today), expiresOn: d.expiresOn }}
                          today={overview.data.today}
                        />
                      </Link>
                    </li>
                  );
                })}
              </ul>
            </Card>
          )}

          {overview.data.warranties.length > 0 && (
            <Card>
              <CardHeader
                title="Garantias acabando"
                description="Se algo apresentou defeito, acione o fabricante ou o prestador antes do fim do prazo."
              />
              <ul className="divide-y divide-stone-100">
                {overview.data.warranties.map((w) => (
                  <li key={`${w.kind}-${w.id}`}>
                    <Link
                      to="/app/imoveis/$propertyId"
                      params={{ propertyId: w.propertyId }}
                      search={{ aba: w.kind === 'equipment' ? 'equipamentos' : w.kind === 'construction' ? 'documentos' : 'historico' }}
                      className="flex items-center gap-3 px-4 py-3.5 hover:bg-stone-50/70 sm:px-6"
                    >
                      <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-amber-50 text-amber-700">
                        <ShieldAlert className="size-5" aria-hidden />
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate font-medium text-stone-900">{w.title}</span>
                        <span className="mt-0.5 block text-sm text-stone-500">
                          {w.kind === 'equipment' ? 'Equipamento' : w.kind === 'construction' ? 'Construção' : 'Serviço'}
                          {overview.data.propertyCount > 1 && ` · ${w.propertyName}`} · até {formatIsoDate(w.warrantyUntil)}
                        </span>
                      </span>
                      <span className="hidden shrink-0 sm:block">
                        <WarrantyBadge status="expiring" until={w.warrantyUntil} today={overview.data.today} />
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            </Card>
          )}
        </div>
      )}

      <TaskDialog taskId={openTask?.id ?? null} initialMode={openTask?.mode} onClose={() => setOpenTask(null)} />
    </>
  );
}

function Stat({
  icon: Icon,
  label,
  value,
  tone,
}: {
  icon: LucideIcon;
  label: string;
  value: number;
  tone: 'red' | 'amber' | 'neutral';
}) {
  return (
    <Card className="p-4 sm:p-5">
      <Icon
        className={cn(
          'size-5',
          tone === 'red' ? 'text-red-600' : tone === 'amber' ? 'text-amber-600' : 'text-stone-400',
        )}
        aria-hidden
      />
      <p className="mt-3 text-2xl font-bold text-stone-900 sm:text-3xl">{value}</p>
      <p className="mt-0.5 text-xs leading-snug text-stone-500 sm:text-sm">{label}</p>
    </Card>
  );
}

function AgendaRow({
  item,
  today,
  showProperty,
  onOpen,
  onComplete,
}: {
  item: AgendaItem;
  today: string;
  showProperty: boolean;
  onOpen: () => void;
  onComplete: () => void;
}) {
  return (
    <li className="flex items-center gap-3 px-4 py-3.5 sm:px-6">
      <button type="button" onClick={onOpen} className="flex min-w-0 flex-1 items-center gap-3 text-left">
        <CategoryIcon category={item.category} />
        <span className="min-w-0 flex-1">
          <span className="block font-medium text-stone-900">{item.title}</span>
          <span className="mt-1 flex flex-wrap items-center gap-2 text-sm text-stone-500">
            <DueBadge date={item.dueDate} status={item.status} today={today} />
            {showProperty && <span className="truncate">{item.propertyName}</span>}
          </span>
        </span>
      </button>
      <button
        type="button"
        onClick={onComplete}
        className={buttonClass({ variant: 'secondary', size: 'sm', className: 'shrink-0' })}
      >
        Concluir
      </button>
    </li>
  );
}

/** Solicitação em andamento no painel: abre a página dela. */
function IssueRow({ issue, today, showProperty }: { issue: OpenIssueItem; today: string; showProperty: boolean }) {
  return (
    <li>
      <Link
        to="/app/solicitacoes/$issueId"
        params={{ issueId: issue.id }}
        className="flex items-center gap-3 px-4 py-3.5 hover:bg-stone-50/70 sm:px-6"
      >
        <CategoryIcon category={issue.category} />
        <span className="min-w-0 flex-1">
          <span className="block font-medium text-stone-900">{issue.title}</span>
          <span className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-stone-500">
            <IssueStatusBadge status={issue.status} />
            <PriorityBadge priority={issue.priority} />
            {issue.scheduledOn && (
              <span className={cn(issue.scheduledOn < today && 'font-medium text-red-700')}>
                {scheduleText(issue.scheduledOn, today)}
              </span>
            )}
            {issue.providerName && <span className="truncate">{issue.providerName}</span>}
            {showProperty && <span className="truncate">{issue.propertyName}</span>}
            {issue.unitName && <span className="whitespace-nowrap">de {issue.unitName}</span>}
          </span>
        </span>
        <span className="hidden shrink-0 items-center gap-0.5 text-sm font-semibold text-brand-700 sm:inline-flex">
          Abrir <ChevronRight className="size-4" aria-hidden />
        </span>
      </Link>
    </li>
  );
}
