import type { ReactNode } from 'react';
import { Link } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import { ChevronRight, ClipboardCheck, FileText, History, Info, MessageSquareWarning, ShieldCheck, Wrench } from 'lucide-react';
import {
  CONSTRUCTION_SYSTEMS,
  HEALTH_AREA_LABELS,
  HEALTH_LEVELS,
  healthVerdicts,
  inspectionTitle,
  ISSUE_STATUSES,
  MEETING_KINDS,
  RISK_LEVELS,
  type HealthArea,
  type HealthMetrics,
  type HealthLevel,
  type HealthVerdict,
} from '@zelo/shared';
import { Alert, Card } from '@/components/ui/misc';
import { Spinner } from '@/components/ui/spinner';
import { errorMessage } from '@/lib/api';
import { cn } from '@/lib/cn';
import { formatDate } from '@/lib/format';
import { healthHistoryQuery, healthQuery } from './queries';
import { ReportButton } from '@/features/organizations/report-dialog';

const LEVEL_STYLE: Record<HealthLevel, string> = {
  ok: 'bg-emerald-50 text-emerald-800 ring-emerald-200',
  attention: 'bg-amber-50 text-amber-900 ring-amber-200',
  urgent: 'bg-red-50 text-red-800 ring-red-200',
  empty: 'bg-stone-100 text-stone-600 ring-stone-200',
};

type Tab = 'plano' | 'documentos' | 'vistorias' | 'solicitacoes' | 'assembleias';

/**
 * Saúde do edifício: uma página que junta o que já está no Zelo, área por área, para o síndico
 * saber por onde começar. Não é laudo nem atestado: as regras estão em healthVerdicts.
 */
/** `report`: o nome do edifício, para quem é da gestão gerar o relatório mensal. */
export function HealthTab({ buildingId, report }: { buildingId: string; report?: string }) {
  const health = useQuery(healthQuery(buildingId));
  if (health.isPending) {
    return (
      <div className="flex justify-center py-12 text-brand-700">
        <Spinner className="size-6" label="Carregando a saúde do edifício" />
      </div>
    );
  }
  if (health.isError) return <Alert tone="error">{errorMessage(health.error)}</Alert>;
  const h = health.data;
  const v = healthVerdicts(h);
  const ordered = (['plan', 'issues', 'inspections', 'warranties', 'documents'] as HealthArea[]).filter((a) => v[a]);
  const urgent = ordered.filter((a) => v[a]!.level === 'urgent').length;
  const attention = ordered.filter((a) => v[a]!.level === 'attention').length;

  const go = (aba: Tab, label: string) => (
    <Link
      to="/app/imoveis/$propertyId"
      params={{ propertyId: buildingId }}
      search={{ aba }}
      className="inline-flex items-center gap-0.5 text-sm font-medium text-brand-700 hover:underline"
    >
      {label} <ChevronRight className="size-4" aria-hidden />
    </Link>
  );

  return (
    <div className="space-y-6">
      <Card>
        <div className="flex flex-wrap items-start gap-4 p-5 sm:p-6">
          <div className="min-w-0 flex-1">
            <h2 className="text-lg font-semibold text-stone-900">
              {urgent ? 'Há prioridades no edifício' : attention ? 'Alguns pontos pedem atenção' : 'O edifício está em dia no Zelo'}
            </h2>
            <p className="mt-1 text-sm text-stone-600">
              {[
                urgent && `${urgent} ${urgent === 1 ? 'área com prioridade' : 'áreas com prioridade'}`,
                attention && `${attention} ${attention === 1 ? 'área pede' : 'áreas pedem'} atenção`,
                `${h.units.linked} de ${h.units.total} unidades ligadas`,
              ]
                .filter(Boolean)
                .join(' · ')}
            </p>
          </div>
          {report && <ReportButton buildingId={buildingId} buildingName={report} />}
        </div>
        <p className="flex items-start gap-2 border-t border-stone-100 px-5 py-3 text-[13px] text-stone-500 sm:px-6">
          <Info className="mt-0.5 size-4 shrink-0" aria-hidden />
          Resumo dos dados cadastrados no Zelo, não laudo nem atestado de regularidade. As obrigações do condomínio dependem da convenção,
          das leis locais e do responsável técnico.
        </p>
      </Card>

      <div className="grid gap-4 lg:grid-cols-2">
        <Area icon={<Wrench className="size-5" aria-hidden />} title="Manutenção" verdict={v.plan!} action={go('plano', 'Abrir o plano')}>
          <Facts
            items={[
              ['Manutenções no plano', h.plan.total],
              ['Atrasadas', h.plan.overdue],
              ['Nos próximos 14 dias', h.plan.dueSoon],
              ['Serviços nos últimos 12 meses', h.plan.doneLast12Months],
            ]}
          />
          {h.plan.toConfirm > 0 && (
            <p className="text-[13px] text-amber-800">
              {h.plan.toConfirm} {h.plan.toConfirm === 1 ? 'tarefa tem' : 'tarefas têm'} periodicidade a confirmar com a norma local ou o
              responsável técnico.
            </p>
          )}
          <List items={h.plan.overdueTasks.map((t) => [t.title, `atrasada desde ${formatDate(t.nextDueDate)}`])} />
        </Area>

        {h.issues && v.issues && (
          <Area
            icon={<MessageSquareWarning className="size-5" aria-hidden />}
            title="Solicitações"
            verdict={v.issues}
            action={go('solicitacoes', 'Ver solicitações')}
          >
            <Facts
              items={[
                ['Em aberto', h.issues.open],
                ['Urgentes', h.issues.highPriority],
                ['Vindas dos moradores', h.issues.fromResidents],
                ['Concluídas em 90 dias', h.issues.doneLast90Days],
              ]}
            />
            <List
              items={h.issues.openList.map((i) => [
                i.title,
                [i.priority === 'high' && 'urgente', ISSUE_STATUSES[i.status].toLowerCase(), i.unitName, formatDate(i.requestedOn)]
                  .filter(Boolean)
                  .join(' · '),
              ])}
            />
          </Area>
        )}

        {h.inspections && v.inspections && (
          <Area
            icon={<ClipboardCheck className="size-5" aria-hidden />}
            title="Vistorias e inspeções"
            verdict={v.inspections}
            action={go('vistorias', 'Ver vistorias')}
          >
            <Facts
              items={[
                ['Última finalizada', h.inspections.last ? `${inspectionTitle(h.inspections.last.kind)}, ${formatDate(h.inspections.last.performedOn)}` : '—'],
                ['Rascunhos', h.inspections.drafts],
              ]}
            />
            {h.inspections.lastTechnical && (
              <p className="text-sm text-stone-700">
                Inspeção técnica de {formatDate(h.inspections.lastTechnical.performedOn)}:{' '}
                {(['critical', 'medium', 'minimal'] as const)
                  .map((r) => `${h.inspections!.lastTechnical!.risks[r]} ${RISK_LEVELS[r].toLowerCase()}`)
                  .join(', ')}{' '}
                em aberto.
              </p>
            )}
          </Area>
        )}

        {h.warranties && v.warranties && (
          <Area
            icon={<ShieldCheck className="size-5" aria-hidden />}
            title="Garantias da construção"
            verdict={v.warranties}
            action={go('documentos', 'Ver garantias')}
          >
            <Facts
              items={[
                ['Vigentes', h.warranties.active],
                ['Com manutenção exigida atrasada', h.warranties.maintenanceOverdue],
              ]}
            />
            <List
              items={h.warranties.ending.map((w) => [
                `${w.title} · ${CONSTRUCTION_SYSTEMS[w.system]}`,
                `termina em ${formatDate(w.endsOn)}`,
              ])}
            />
          </Area>
        )}

        {h.documents && v.documents && (
          <Area icon={<FileText className="size-5" aria-hidden />} title="Documentos e assembleias" verdict={v.documents} action={go('documentos', 'Ver documentos')}>
            <List
              items={[
                ...h.documents.expired.map((d) => [d.title, `venceu em ${formatDate(d.expiresOn)}`] as [string, string]),
                ...h.documents.expiring.map((d) => [d.title, `vence em ${formatDate(d.expiresOn)}`] as [string, string]),
                ...h.documents.missingEssential.map((label) => [label, 'não cadastrado'] as [string, string]),
              ]}
            />
            <p className="text-sm text-stone-700">
              {h.documents.lastMeeting
                ? `Última assembleia registrada: ${h.documents.lastMeeting.title} (${MEETING_KINDS[h.documents.lastMeeting.kind].toLowerCase()}), ${formatDate(h.documents.lastMeeting.heldOn)}.`
                : 'Nenhuma assembleia registrada.'}{' '}
              {go('assembleias', 'Assembleias')}
            </p>
          </Area>
        )}
      </div>

      <HealthHistory buildingId={buildingId} />
    </div>
  );
}

const DOT_STYLE: Record<HealthLevel, string> = {
  ok: 'bg-emerald-500',
  attention: 'bg-amber-400',
  urgent: 'bg-red-500',
  empty: 'bg-stone-300',
};

/**
 * A evolução, semana a semana: um retrato tirado pelo Zelo toda semana e nunca editado.
 * Cada linha é uma área; cada coluna, uma semana (a mais recente à direita).
 */
function HealthHistory({ buildingId }: { buildingId: string }) {
  const history = useQuery(healthHistoryQuery(buildingId));
  if (history.isPending || history.isError) return null;
  const weeks = [...history.data].reverse();
  const areas = (['plan', 'issues', 'inspections', 'warranties', 'documents'] as HealthArea[]).filter((a) =>
    weeks.some((w) => w.levels[a]),
  );
  const first = weeks[0];
  const last = weeks.at(-1);
  const trend = (pick: (m: HealthMetrics) => number | null, label: string) => {
    if (!first || !last || first === last) return null;
    const a = pick(first.metrics);
    const b = pick(last.metrics);
    if (a === null || b === null || a === b) return null;
    return `${label}: de ${a} para ${b}`;
  };
  const changes = [
    trend((m) => m.planOverdue, 'manutenções atrasadas'),
    trend((m) => m.issuesOpen, 'solicitações abertas'),
    trend((m) => m.documentsExpired, 'documentos vencidos'),
    trend((m) => m.unitsLinked, 'unidades ligadas'),
  ].filter(Boolean);

  return (
    <Card>
      <div className="p-5 sm:p-6">
        <h2 className="flex items-center gap-2 text-lg font-semibold text-stone-900">
          <History className="size-5 text-stone-500" aria-hidden /> Evolução
        </h2>
        <p className="mt-1 text-sm text-stone-600">
          {weeks.length <= 1
            ? 'O Zelo tira um retrato da saúde por semana. A evolução aparece a partir da segunda semana.'
            : `Um retrato por semana, desde ${formatDate(first!.periodStart)}. ${changes.length ? `${changes.join(' · ').replace(/^./, (c) => c.toUpperCase())}.` : 'Sem mudança nos números principais.'}`}
        </p>
      </div>
      {weeks.length > 0 && (
        <div className="overflow-x-auto border-t border-stone-100 px-5 py-4 sm:px-6">
          <table className="text-sm">
            <caption className="sr-only">Situação de cada área por semana</caption>
            <thead>
              <tr>
                <th scope="col" className="pr-4 text-left font-medium text-stone-500">
                  Área
                </th>
                {weeks.map((w) => (
                  <th key={w.periodStart} scope="col" className="px-1 text-center text-[11px] font-normal text-stone-500">
                    {w.periodStart.slice(8, 10)}/{w.periodStart.slice(5, 7)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {areas.map((a) => (
                <tr key={a}>
                  <th scope="row" className="whitespace-nowrap py-1 pr-4 text-left font-normal text-stone-700">
                    {HEALTH_AREA_LABELS[a]}
                  </th>
                  {weeks.map((w) => {
                    const level = w.levels[a];
                    return (
                      <td key={w.periodStart} className="px-1 text-center">
                        <span
                          className={cn('inline-block size-3 rounded-full', level ? DOT_STYLE[level] : 'bg-transparent ring-1 ring-stone-200')}
                          title={level ? `${formatDate(w.periodStart)}: ${HEALTH_LEVELS[level]}` : 'Sem retrato desta área'}
                        />
                        <span className="sr-only">{level ? HEALTH_LEVELS[level] : 'sem dado'}</span>
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
          <p className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-xs text-stone-500">
            {(Object.keys(DOT_STYLE) as HealthLevel[]).map((l) => (
              <span key={l} className="inline-flex items-center gap-1.5">
                <span className={cn('inline-block size-2.5 rounded-full', DOT_STYLE[l])} aria-hidden /> {HEALTH_LEVELS[l]}
              </span>
            ))}
          </p>
        </div>
      )}
    </Card>
  );
}

function Area({
  icon,
  title,
  verdict,
  action,
  children,
}: {
  icon: ReactNode;
  title: string;
  verdict: HealthVerdict;
  action: ReactNode;
  children: ReactNode;
}) {
  return (
    <Card className="flex flex-col">
      <div className="flex items-start gap-3 p-5 pb-3">
        <span className="grid size-10 shrink-0 place-items-center rounded-lg bg-stone-50 text-stone-700 ring-1 ring-stone-200">{icon}</span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="font-semibold text-stone-900">{title}</h3>
            <span className={cn('rounded-full px-2 py-0.5 text-xs font-medium ring-1', LEVEL_STYLE[verdict.level])}>
              {HEALTH_LEVELS[verdict.level]}
            </span>
          </div>
          <p className="mt-0.5 text-sm text-stone-600">{verdict.reason}</p>
        </div>
      </div>
      <div className="flex-1 space-y-3 px-5 pb-4">{children}</div>
      <div className="border-t border-stone-100 px-5 py-2.5">{action}</div>
    </Card>
  );
}

function Facts({ items }: { items: [string, ReactNode][] }) {
  return (
    <dl className="grid grid-cols-2 gap-x-4 gap-y-2">
      {items.map(([label, value]) => (
        <div key={label}>
          <dt className="text-[13px] text-stone-500">{label}</dt>
          <dd className="text-sm font-semibold text-stone-900">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

function List({ items }: { items: [string, string][] }) {
  if (!items.length) return null;
  return (
    <ul className="divide-y divide-stone-100 rounded-md ring-1 ring-stone-100">
      {items.map(([title, meta], i) => (
        <li key={`${title}-${i}`} className="flex flex-wrap items-baseline gap-x-2 px-3 py-2 text-sm">
          <span className="min-w-0 flex-1 text-stone-800">{title}</span>
          <span className="text-[13px] text-stone-500">{meta}</span>
        </li>
      ))}
    </ul>
  );
}
