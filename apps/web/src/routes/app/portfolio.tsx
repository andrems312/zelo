import { useState, type FormEvent } from 'react';
import { Link, useNavigate, useSearch } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import {
  ArrowDownRight,
  ArrowUpRight,
  Building,
  CalendarClock,
  Check,
  Copy,
  KeyRound,
  Mail,
  MapPin,
  Minus,
  RefreshCw,
  ShieldCheck,
  Trash2,
  UserPlus,
  Users,
} from 'lucide-react';
import {
  END_REASONS,
  HEALTH_AREA_LABELS,
  HEALTH_LEVELS,
  MANAGEMENT_ACCESS,
  ORG_ROLE_HINTS,
  ORG_ROLES,
  orgCan,
  todayIn,
  type HealthArea,
  type Organization,
  type OrgRole,
  type Portfolio,
  type PortfolioBuilding,
} from '@zelo/shared';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Checkbox, Field, SelectField } from '@/components/ui/field';
import { Alert, Card, CardHeader, PageHeader } from '@/components/ui/misc';
import { Spinner } from '@/components/ui/spinner';
import { useToast } from '@/components/ui/toast';
import {
  orgManagementsQuery,
  orgMembersQuery,
  organizationsQuery,
  portfolioQuery,
  useAssignTeam,
  useCreateOrganization,
  useInviteToOrg,
  useLeaveBuilding,
  useRemoveOrgMember,
  useRenewOrgCode,
  useRevokeOrgInvite,
  useUpdateOrgMember,
  type ManagementWithAssigned,
} from '@/features/organizations/queries';
import { DraftsCard, PendingDraftsNotice } from '@/features/organizations/drafts-panel';
import { DOT, ReportButton } from '@/features/organizations/report-dialog';
import { EmptyState, formatIsoDate } from '@/features/properties/ui';
import { ApiError, errorMessage } from '@/lib/api';
import { cn } from '@/lib/cn';
import { formatDate } from '@/lib/format';

type Aba = 'painel' | 'edificios' | 'equipe';
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
export const formatOrgCode = (code: string) => `${code.slice(0, 4)}-${code.slice(4)}`;
const AREAS: HealthArea[] = ['plan', 'issues', 'inspections', 'warranties', 'documents'];

/**
 * Carteira da administradora: os edifícios que os síndicos liberaram, com o que pede atenção
 * primeiro, o que piorou, as urgências e os vencimentos. Nada das unidades.
 */
export function PortfolioPage() {
  const { org: orgParam, aba } = useSearch({ from: '/app/carteira' });
  const navigate = useNavigate();
  const orgs = useQuery(organizationsQuery);

  if (orgs.isPending) {
    return (
      <div className="flex justify-center py-16 text-brand-700">
        <Spinner className="size-7" label="Carregando a carteira" />
      </div>
    );
  }
  if (orgs.isError) return <Alert tone="error">{errorMessage(orgs.error)}</Alert>;
  if (!orgs.data.length) return <CreateOrganization />;

  const org = orgs.data.find((o) => o.id === orgParam) ?? orgs.data[0]!;
  const tab: Aba = aba ?? 'painel';
  const go = (next: Partial<{ org: string; aba: Aba }>) => void navigate({ to: '/app/carteira', search: { org: org.id, aba: tab, ...next } });

  return (
    <>
      <PageHeader
        title="Carteira"
        description={`${org.name} · ${org.buildings === 1 ? '1 edifício' : `${org.buildings} edifícios`} · ${ORG_ROLES[org.myRole]}`}
        action={
          orgs.data.length > 1 ? (
            <SelectField label="Administradora" value={org.id} onChange={(e) => go({ org: e.target.value, aba: 'painel' })}>
              {orgs.data.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.name}
                </option>
              ))}
            </SelectField>
          ) : undefined
        }
      />
      <div role="tablist" aria-label="Seções da carteira" className="mb-6 flex gap-1 overflow-x-auto overflow-y-hidden border-b border-stone-200">
        {(
          [
            ['painel', 'Painel'],
            ['edificios', 'Edifícios e equipe'],
            ['equipe', 'Pessoas'],
          ] as const
        ).map(([key, label]) => (
          <button
            key={key}
            role="tab"
            aria-selected={tab === key}
            onClick={() => go({ aba: key })}
            className={cn(
              '-mb-px border-b-2 px-3 py-2 text-sm font-medium whitespace-nowrap',
              tab === key ? 'border-brand-700 text-brand-800' : 'border-transparent text-stone-500 hover:text-stone-800',
            )}
          >
            {label}
          </button>
        ))}
      </div>
      {tab === 'painel' && <Dashboard org={org} />}
      {tab === 'edificios' && <Managements org={org} />}
      {tab === 'equipe' && <Team org={org} />}
    </>
  );
}

function CreateOrganization() {
  const create = useCreateOrganization();
  const [name, setName] = useState('');
  const [taxId, setTaxId] = useState('');
  const fields = create.error instanceof ApiError ? create.error.fields : undefined;
  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    await create.mutateAsync({ name, taxId: taxId || undefined }).catch(() => undefined);
  }
  return (
    <>
      <PageHeader title="Carteira da administradora" description="Para quem administra vários condomínios e quer acompanhar todos num só lugar." />
      <div className="grid gap-6 lg:grid-cols-[1fr_20rem]">
        <Card className="p-5 sm:p-6">
          <h2 className="text-base font-semibold text-stone-900">Cadastrar a administradora</h2>
          <p className="mt-1 text-sm text-stone-600">
            Você será a administradora principal. Depois, convide a equipe e passe o código da administradora aos síndicos.
          </p>
          <form onSubmit={onSubmit} className="mt-4 space-y-4">
            <Field label="Nome da administradora" value={name} onChange={(e) => setName(e.target.value)} error={fields?.name} required />
            <Field
              label="CNPJ (opcional)"
              hint="Só para identificação no código que o síndico confere."
              value={taxId}
              onChange={(e) => setTaxId(e.target.value)}
              error={fields?.taxId}
              inputMode="numeric"
            />
            {create.isError && !fields && <Alert tone="error">{errorMessage(create.error)}</Alert>}
            <Button type="submit" loading={create.isPending}>
              Cadastrar
            </Button>
          </form>
        </Card>
        <Card className="p-5 text-sm text-stone-600">
          <h3 className="mb-2 flex items-center gap-1.5 font-semibold text-stone-900">
            <ShieldCheck className="size-4 text-brand-700" aria-hidden /> Como funciona o acesso
          </h3>
          <ul className="list-disc space-y-1.5 pl-4">
            <li>O síndico decide: ele digita o código da administradora no edifício e pode encerrar quando quiser.</li>
            <li>A equipe vê o edifício e as áreas comuns. As unidades e os dados dos moradores continuam privados.</li>
            <li>Se o condomínio trocar de administradora, o histórico fica com o edifício.</li>
          </ul>
        </Card>
      </div>
    </>
  );
}

// ---------------------------------------------------------------------------
// Painel
// ---------------------------------------------------------------------------

function Dashboard({ org }: { org: Organization }) {
  const portfolio = useQuery(portfolioQuery(org.id));
  const [onlyMine, setOnlyMine] = useState(false);
  const [filter, setFilter] = useState<'all' | 'urgent' | 'worse'>('all');
  if (portfolio.isPending) {
    return (
      <div className="flex justify-center py-12 text-brand-700">
        <Spinner className="size-6" label="Calculando a carteira" />
      </div>
    );
  }
  if (portfolio.isError) return <Alert tone="error">{errorMessage(portfolio.error)}</Alert>;
  const p = portfolio.data;
  if (!p.buildings.length) {
    return (
      <div className="space-y-4">
        <PendingDraftsNotice org={org} count={p.totals.pendingDrafts} />
        <NoBuildings org={org} scope={p.scope} />
      </div>
    );
  }
  const shown = p.buildings
    .filter((b) => !onlyMine || b.mine)
    .filter((b) => filter === 'all' || (filter === 'urgent' ? Object.values(b.levels).includes('urgent') : b.trend === 'worse'));
  const worse = p.buildings.filter((b) => b.trend === 'worse');

  return (
    <div className="space-y-6">
      <PendingDraftsNotice org={org} count={p.totals.pendingDrafts} />
      <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Kpi label="Edifícios" value={p.totals.buildings} hint={`${p.totals.unitsLinked} de ${plural(p.totals.unitsTotal, 'unidade ligada', 'unidades ligadas')}`} />
        <Kpi label="Com prioridade" value={p.totals.urgent} tone={p.totals.urgent ? 'red' : undefined} hint={p.totals.attention === 1 ? '1 pede atenção' : `${p.totals.attention} pedem atenção`} />
        <Kpi label="Pioraram" value={p.totals.worsened} tone={p.totals.worsened ? 'red' : undefined} hint="nas últimas 4 semanas" />
        <Kpi
          label="Solicitações abertas"
          value={p.totals.openIssues}
          tone={p.totals.urgentIssues ? 'amber' : undefined}
          hint={`${plural(p.totals.urgentIssues, 'urgente', 'urgentes')} · ${plural(p.totals.planOverdue, 'manutenção atrasada', 'manutenções atrasadas')}`}
        />
      </dl>

      {worse.length > 0 && (
        <Card>
          <CardHeader title="Pioraram desde o último mês" description="Comparado ao retrato semanal de cerca de 4 semanas atrás, com as mesmas regras." />
          <ul className="divide-y divide-stone-100">
            {worse.map((b) => (
              <li key={b.buildingId} className="flex flex-wrap items-center justify-between gap-2 px-5 py-3 text-sm">
                <BuildingLink b={b} />
                <span className="text-red-800">
                  {b.worsened.map((a) => HEALTH_AREA_LABELS[a]).join(', ')}
                  {b.comparedTo && <span className="text-stone-500"> · desde {formatIsoDate(b.comparedTo)}</span>}
                </span>
              </li>
            ))}
          </ul>
        </Card>
      )}

      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader title="Solicitações que pedem atenção" description="Urgentes ou abertas há mais de 30 dias." />
          {p.issues.length === 0 ? (
            <p className="px-5 pb-5 text-sm text-stone-500">Nada urgente nem parado há muito tempo.</p>
          ) : (
            <ul className="divide-y divide-stone-100">
              {p.issues.slice(0, 12).map((i) => (
                <li key={i.id} className="px-5 py-2.5 text-sm">
                  <Link to="/app/solicitacoes/$issueId" params={{ issueId: i.id }} className="font-medium text-stone-900 hover:underline">
                    {i.title}
                  </Link>
                  <p className="text-[13px] text-stone-500">
                    {i.buildingName}
                    {i.unitName && ` · ${i.unitName}`} · desde {formatIsoDate(i.requestedOn)}
                    {i.reason === 'urgent' ? (
                      <span className="ml-1.5 rounded-full bg-red-50 px-1.5 py-0.5 text-xs font-medium text-red-800">Urgente</span>
                    ) : (
                      <span className="ml-1.5 rounded-full bg-amber-50 px-1.5 py-0.5 text-xs font-medium text-amber-800">Parada</span>
                    )}
                  </p>
                </li>
              ))}
            </ul>
          )}
        </Card>
        <Card>
          <CardHeader title="Vencimentos" description="AVCB, laudos, seguros e outros documentos, e garantias da construtora, nos próximos 90 dias." />
          {p.deadlines.length === 0 ? (
            <p className="px-5 pb-5 text-sm text-stone-500">Nenhum vencimento nos próximos 90 dias.</p>
          ) : (
            <ul className="divide-y divide-stone-100">
              {p.deadlines.slice(0, 12).map((d, idx) => (
                <li key={`${d.buildingId}-${d.title}-${idx}`} className="flex items-start gap-3 px-5 py-2.5 text-sm">
                  <CalendarClock className={cn('mt-0.5 size-4 shrink-0', d.expired ? 'text-red-600' : 'text-amber-600')} aria-hidden />
                  <div className="min-w-0 flex-1">
                    <p className="font-medium text-stone-900">
                      {d.label}: {d.title}
                    </p>
                    <p className="text-[13px] text-stone-500">
                      {d.buildingName} · {d.expired ? 'venceu em' : 'vence em'} {formatIsoDate(d.date)}
                    </p>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>

      <Card>
        <div className="flex flex-wrap items-center justify-between gap-3 px-5 pt-5">
          <h2 className="text-base font-semibold text-stone-900">Edifícios</h2>
          <div className="flex flex-wrap items-center gap-3 text-sm">
            <select
              aria-label="Filtrar edifícios"
              value={filter}
              onChange={(e) => setFilter(e.target.value as typeof filter)}
              className="rounded-lg border-stone-300 py-1.5 text-sm"
            >
              <option value="all">Todos</option>
              <option value="urgent">Com prioridade</option>
              <option value="worse">Que pioraram</option>
            </select>
            {p.scope === 'all' && <Checkbox label="Só os atribuídos a mim" checked={onlyMine} onChange={(e) => setOnlyMine(e.target.checked)} />}
          </div>
        </div>
        <ul className="mt-3 divide-y divide-stone-100">
          {shown.map((b) => (
            <BuildingRow key={b.buildingId} b={b} />
          ))}
          {shown.length === 0 && <li className="px-5 py-6 text-sm text-stone-500">Nenhum edifício com esse filtro.</li>}
        </ul>
      </Card>
      <p className="text-xs text-stone-500">
        As situações são avisos de organização, calculados com o que está registrado em cada edifício, não laudos. Prazos legais e periodicidades
        obrigatórias dependem de norma e da legislação local.
      </p>
    </div>
  );
}

function NoBuildings({ org, scope }: { org: Organization; scope: Portfolio['scope'] }) {
  return (
    <Card>
      <EmptyState
        icon={Building}
        title={scope === 'all' ? 'Nenhum edifício na carteira ainda' : 'Nenhum edifício atribuído a você'}
        action={scope === 'all' && org.connectCode ? <CodeBox code={org.connectCode} orgId={org.id} className="text-left" /> : undefined}
      >
        {scope === 'all'
          ? 'Passe o código da administradora ao síndico (ele abre o edifício no Zelo, vai na aba Administradora e digita o código), ou pré-cadastre o edifício em "Edifícios e equipe" para convidar o síndico por e-mail.'
          : 'Peça a quem administra a administradora no Zelo para atribuir edifícios a você.'}
      </EmptyState>
    </Card>
  );
}

function Kpi({ label, value, hint, tone }: { label: string; value: number; hint?: string; tone?: 'red' | 'amber' }) {
  return (
    <div className="rounded-xl bg-white p-3.5 ring-1 ring-stone-200">
      <dt className="text-[13px] leading-snug text-stone-500">{label}</dt>
      <dd className={cn('mt-1 text-2xl font-bold tabular-nums', tone === 'red' ? 'text-red-700' : tone === 'amber' ? 'text-amber-700' : 'text-stone-900')}>
        {value}
      </dd>
      {hint && <p className="mt-0.5 text-xs text-stone-500">{hint}</p>}
    </div>
  );
}

function BuildingLink({ b }: { b: PortfolioBuilding }) {
  return (
    <Link to="/app/imoveis/$propertyId" params={{ propertyId: b.buildingId }} search={{ aba: 'saude' }} className="font-semibold text-stone-900 hover:underline">
      {b.name}
    </Link>
  );
}

function Trend({ b }: { b: PortfolioBuilding }) {
  if (b.trend === 'new') return <span className="text-xs text-stone-500">Sem histórico ainda</span>;
  const map = {
    worse: { icon: ArrowDownRight, text: 'Piorou', cls: 'text-red-700' },
    better: { icon: ArrowUpRight, text: 'Melhorou', cls: 'text-emerald-700' },
    same: { icon: Minus, text: 'Estável', cls: 'text-stone-500' },
  } as const;
  const t = map[b.trend];
  return (
    <span className={cn('inline-flex items-center gap-0.5 text-xs font-medium', t.cls)}>
      <t.icon className="size-3.5" aria-hidden /> {t.text}
    </span>
  );
}

function BuildingRow({ b }: { b: PortfolioBuilding }) {
  const today = todayIn();
  return (
    <li className="flex flex-wrap items-center gap-x-6 gap-y-2 px-5 py-3.5">
      <div className="min-w-48 flex-1">
        <BuildingLink b={b} />
        <p className="flex flex-wrap items-center gap-x-2 text-[13px] text-stone-500">
          {(b.city || b.state) && (
            <span className="inline-flex items-center gap-0.5">
              <MapPin className="size-3.5" aria-hidden /> {[b.city, b.state].filter(Boolean).join('/')}
            </span>
          )}
          <span>{b.access === 'viewer' ? 'Consulta' : 'Gestão'}</span>
          {b.team.length > 0 && <span>· {b.team.join(', ')}</span>}
        </p>
      </div>
      <div className="flex items-center gap-1.5" aria-label="Situação por área">
        {AREAS.map((a) => {
          const level = b.levels[a];
          if (!level) return null;
          return (
            <span key={a} className="inline-flex items-center gap-1 text-xs text-stone-600" title={`${HEALTH_AREA_LABELS[a]}: ${HEALTH_LEVELS[level]}`}>
              <span className={cn('inline-block size-2.5 rounded-full', DOT[level])} aria-hidden />
              <span className="sr-only">
                {HEALTH_AREA_LABELS[a]}: {HEALTH_LEVELS[level]}
              </span>
            </span>
          );
        })}
      </div>
      <div className="w-24">
        <Trend b={b} />
      </div>
      <div className="w-44 text-[13px] text-stone-600">
        {b.issues ? (
          <span className={cn(b.issues.urgent && 'font-medium text-red-700')}>
            {b.issues.open} {b.issues.open === 1 ? 'aberta' : 'abertas'}
            {b.issues.urgent > 0 && ` · ${b.issues.urgent} urgente${b.issues.urgent > 1 ? 's' : ''}`}
          </span>
        ) : null}
        {b.nextDeadline && (
          <p className={cn('truncate', b.nextDeadline.date < today ? 'text-red-700' : 'text-stone-500')}>
            {b.nextDeadline.label} · {formatIsoDate(b.nextDeadline.date)}
          </p>
        )}
      </div>
      <ReportButton buildingId={b.buildingId} buildingName={b.name} />
    </li>
  );
}

// ---------------------------------------------------------------------------
// Edifícios e equipe atribuída
// ---------------------------------------------------------------------------

function Managements({ org }: { org: Organization }) {
  const managements = useQuery(orgManagementsQuery(org.id));
  const members = useQuery(orgMembersQuery(org.id));
  const [editing, setEditing] = useState<ManagementWithAssigned | null>(null);
  const [leaving, setLeaving] = useState<ManagementWithAssigned | null>(null);
  const admin = orgCan(org.myRole, 'org.buildings');
  if (managements.isPending) return <Spinner className="mx-auto size-6 text-brand-700" label="Carregando" />;
  if (managements.isError) return <Alert tone="error">{errorMessage(managements.error)}</Alert>;
  const active = managements.data.filter((m) => !m.endedAt);
  const ended = managements.data.filter((m) => m.endedAt);
  const nameOf = new Map((members.data?.members ?? []).map((m) => [m.userId, m.name]));

  return (
    <div className="space-y-6">
      <DraftsCard org={org} />
      {org.connectCode && (
        <Card className="p-5">
          <p className="text-sm text-stone-600">
            Para um edifício entrar na carteira, o síndico abre o edifício no Zelo, vai na aba <strong>Administradora</strong> e digita este código.
            Ele escolhe se a equipe faz a gestão ou só consulta, e pode encerrar quando quiser.
          </p>
          <CodeBox code={org.connectCode} orgId={org.id} className="mt-3" />
        </Card>
      )}
      <Card>
        <CardHeader
          title={`Edifícios na carteira (${active.length})`}
          description="Quem administra trabalha em todos. Gerentes e assistentes, só nos atribuídos a eles."
        />
        {active.length === 0 ? (
          <p className="px-5 pb-5 text-sm text-stone-500">Nenhum edifício ainda.</p>
        ) : (
          <ul className="divide-y divide-stone-100">
            {active.map((m) => (
              <li key={m.id} className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5">
                <div className="min-w-0">
                  <Link to="/app/imoveis/$propertyId" params={{ propertyId: m.building.id }} className="font-semibold text-stone-900 hover:underline">
                    {m.building.name}
                  </Link>
                  <p className="text-[13px] text-stone-500">
                    {m.access === 'viewer' ? 'Consulta' : 'Gestão'} · desde {formatDate(m.startedAt)}
                    {m.grantedByName && ` · liberado por ${m.grantedByName}`}
                  </p>
                  <p className="mt-0.5 text-[13px] text-stone-600">
                    <Users className="mr-1 inline size-3.5" aria-hidden />
                    {m.assigned.length ? m.assigned.map((id) => nameOf.get(id) ?? '—').join(', ') : 'Ninguém atribuído (só quem administra)'}
                  </p>
                </div>
                {admin && (
                  <div className="flex gap-1">
                    <Button variant="secondary" size="sm" onClick={() => setEditing(m)}>
                      Equipe
                    </Button>
                    <Button variant="ghost" size="sm" onClick={() => setLeaving(m)}>
                      Encerrar
                    </Button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </Card>
      {admin && ended.length > 0 && (
        <Card>
          <CardHeader title="Encerrados" description="O histórico do edifício ficou com o condomínio; a equipe não tem mais acesso." />
          <ul className="divide-y divide-stone-100">
            {ended.map((m) => (
              <li key={m.id} className="px-5 py-3 text-sm">
                <p className="font-medium text-stone-800">{m.building.name}</p>
                <p className="text-[13px] text-stone-500">
                  {formatDate(m.startedAt)} a {formatDate(m.endedAt!)} · {m.endReason ? END_REASONS[m.endReason] : 'Encerrado'}
                </p>
              </li>
            ))}
          </ul>
        </Card>
      )}
      {editing && members.data && (
        <AssignDialog
          orgId={org.id}
          management={editing}
          staff={members.data.members.filter((m) => m.role !== 'admin')}
          onClose={() => setEditing(null)}
        />
      )}
      {leaving && <LeaveDialog management={leaving} onClose={() => setLeaving(null)} />}
    </div>
  );
}

function AssignDialog({
  orgId,
  management,
  staff,
  onClose,
}: {
  orgId: string;
  management: ManagementWithAssigned;
  staff: { userId: string; name: string; role: OrgRole }[];
  onClose: () => void;
}) {
  const assign = useAssignTeam(orgId);
  const toast = useToast();
  const [chosen, setChosen] = useState(new Set(management.assigned));
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={`Equipe de ${management.building.name}`}
      description={`Gerentes trabalham no edifício${management.access === 'viewer' ? ' (aqui só em consulta, como o síndico definiu)' : ''}; assistentes só consultam.`}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancelar
          </Button>
          <Button
            loading={assign.isPending}
            onClick={async () => {
              try {
                await assign.mutateAsync({ managementId: management.id, userIds: [...chosen] });
                toast.success('Equipe atualizada.');
                onClose();
              } catch (e) {
                toast.error(errorMessage(e));
              }
            }}
          >
            Salvar
          </Button>
        </>
      }
    >
      {staff.length === 0 ? (
        <p className="text-sm text-stone-600">Convide gerentes ou assistentes na aba Pessoas para atribuí-los aos edifícios.</p>
      ) : (
        <div className="space-y-2">
          {staff.map((s) => (
            <Checkbox
              key={s.userId}
              label={`${s.name} · ${ORG_ROLES[s.role]}`}
              checked={chosen.has(s.userId)}
              onChange={(e) => {
                const next = new Set(chosen);
                if (e.target.checked) next.add(s.userId);
                else next.delete(s.userId);
                setChosen(next);
              }}
            />
          ))}
        </div>
      )}
    </Dialog>
  );
}

function LeaveDialog({ management, onClose }: { management: ManagementWithAssigned; onClose: () => void }) {
  const leave = useLeaveBuilding();
  const toast = useToast();
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={`Encerrar ${management.building.name}?`}
      description="A equipe perde o acesso ao edifício agora. Tudo o que foi registrado continua com o condomínio. Para voltar, o síndico precisa digitar o código de novo."
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancelar
          </Button>
          <Button
            variant="danger"
            loading={leave.isPending}
            onClick={async () => {
              try {
                await leave.mutateAsync(management.id);
                toast.success('Vínculo encerrado.');
                onClose();
              } catch (e) {
                toast.error(errorMessage(e));
              }
            }}
          >
            Encerrar
          </Button>
        </>
      }
    />
  );
}

// ---------------------------------------------------------------------------
// Pessoas da administradora
// ---------------------------------------------------------------------------

function Team({ org }: { org: Organization }) {
  const data = useQuery(orgMembersQuery(org.id));
  const invite = useInviteToOrg(org.id);
  const revoke = useRevokeOrgInvite(org.id);
  const update = useUpdateOrgMember(org.id);
  const remove = useRemoveOrgMember(org.id);
  const toast = useToast();
  const navigate = useNavigate();
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<OrgRole>('manager');
  const admin = orgCan(org.myRole, 'org.team');
  const fields = invite.error instanceof ApiError ? invite.error.fields : undefined;
  if (data.isPending) return <Spinner className="mx-auto size-6 text-brand-700" label="Carregando" />;
  if (data.isError) return <Alert tone="error">{errorMessage(data.error)}</Alert>;

  async function onInvite(e: FormEvent) {
    e.preventDefault();
    try {
      await invite.mutateAsync({ email, role });
      toast.success(`Convite enviado para ${email}.`);
      setEmail('');
    } catch {
      /* aparece no campo */
    }
  }

  return (
    <div className="space-y-6">
      {admin && (
        <Card className="p-5">
          <h2 className="text-base font-semibold text-stone-900">Convidar para a equipe</h2>
          <form onSubmit={onInvite} className="mt-3 grid gap-3 sm:grid-cols-[1fr_14rem_auto] sm:items-end">
            <Field label="E-mail" type="email" value={email} onChange={(e) => setEmail(e.target.value)} error={fields?.email} required />
            <SelectField label="Papel" value={role} onChange={(e) => setRole(e.target.value as OrgRole)}>
              {(Object.keys(ORG_ROLES) as OrgRole[]).map((r) => (
                <option key={r} value={r}>
                  {ORG_ROLES[r]}
                </option>
              ))}
            </SelectField>
            <Button type="submit" loading={invite.isPending}>
              <UserPlus className="size-4" aria-hidden /> Convidar
            </Button>
          </form>
          <p className="mt-2 text-[13px] text-stone-500">{ORG_ROLE_HINTS[role]}</p>
          {invite.isError && !fields && <Alert tone="error" className="mt-3">{errorMessage(invite.error)}</Alert>}
        </Card>
      )}
      <Card>
        <CardHeader title={`Equipe (${data.data.members.length})`} />
        <ul className="divide-y divide-stone-100">
          {data.data.members.map((m) => (
            <li key={m.userId} className="flex flex-wrap items-center justify-between gap-3 px-5 py-3">
              <div className="min-w-0">
                <p className="font-medium text-stone-900">
                  {m.name} {m.isYou && <span className="text-xs font-normal text-stone-500">(você)</span>}
                </p>
                <p className="text-[13px] text-stone-500">
                  {[m.email, m.role === 'admin' ? 'todos os edifícios' : `${m.buildings} ${m.buildings === 1 ? 'edifício' : 'edifícios'}`].filter(Boolean).join(' · ')}
                </p>
              </div>
              <div className="flex items-center gap-2">
                {admin ? (
                  <select
                    aria-label={`Papel de ${m.name}`}
                    value={m.role}
                    onChange={async (e) => {
                      try {
                        await update.mutateAsync({ userId: m.userId, role: e.target.value as OrgRole });
                        toast.success('Papel atualizado.');
                      } catch (err) {
                        toast.error(errorMessage(err));
                      }
                    }}
                    className="rounded-lg border-stone-300 py-1.5 text-sm"
                  >
                    {(Object.keys(ORG_ROLES) as OrgRole[]).map((r) => (
                      <option key={r} value={r}>
                        {ORG_ROLES[r]}
                      </option>
                    ))}
                  </select>
                ) : (
                  <span className="text-sm text-stone-600">{ORG_ROLES[m.role]}</span>
                )}
                {(admin || m.isYou) && (
                  <Button
                    variant="ghost"
                    size="sm"
                    aria-label={m.isYou ? 'Sair da administradora' : `Remover ${m.name}`}
                    onClick={async () => {
                      if (!window.confirm(m.isYou ? 'Sair da administradora? Você perde o acesso aos edifícios dela.' : `Remover ${m.name} da equipe? A pessoa perde o acesso aos edifícios.`)) return;
                      try {
                        await remove.mutateAsync(m.userId);
                        toast.success(m.isYou ? 'Você saiu da administradora.' : 'Pessoa removida.');
                        if (m.isYou) await navigate({ to: '/app' });
                      } catch (err) {
                        toast.error(errorMessage(err));
                      }
                    }}
                  >
                    <Trash2 className="size-4" aria-hidden />
                  </Button>
                )}
              </div>
            </li>
          ))}
        </ul>
      </Card>
      {admin && data.data.invites.length > 0 && (
        <Card>
          <CardHeader title="Convites pendentes" />
          <ul className="divide-y divide-stone-100">
            {data.data.invites.map((i) => (
              <li key={i.id} className="flex items-center justify-between gap-3 px-5 py-3 text-sm">
                <span className="flex items-center gap-1.5 text-stone-700">
                  <Mail className="size-4 text-stone-400" aria-hidden /> {i.email} · {ORG_ROLES[i.role]} · até {formatDate(i.expiresAt)}
                </span>
                <Button variant="ghost" size="sm" onClick={() => void revoke.mutateAsync(i.id).catch((e) => toast.error(errorMessage(e)))}>
                  Cancelar
                </Button>
              </li>
            ))}
          </ul>
        </Card>
      )}
      <p className="text-xs text-stone-500">
        A equipe nunca recebe acesso às unidades nem aos dados dos moradores: só ao edifício e às áreas comuns, enquanto o síndico mantiver a administradora.
      </p>
    </div>
  );
}

function CodeBox({ code, orgId, className }: { code: string; orgId: string; className?: string }) {
  const renew = useRenewOrgCode(orgId);
  const toast = useToast();
  const [copied, setCopied] = useState(false);
  const formatted = formatOrgCode(code);
  return (
    <div className={cn('rounded-lg bg-stone-50 p-3.5 ring-1 ring-stone-200 ring-inset', className)}>
      <p className="flex items-center gap-1.5 text-[13px] font-medium text-stone-600">
        <KeyRound className="size-3.5" aria-hidden /> Código da administradora
      </p>
      <div className="mt-1.5 flex flex-wrap items-center gap-2">
        <code className="font-mono text-xl font-bold tracking-widest text-stone-900">{formatted}</code>
        <Button
          variant="secondary"
          size="sm"
          onClick={async () => {
            await navigator.clipboard.writeText(formatted);
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
          }}
        >
          {copied ? <Check className="size-4" aria-hidden /> : <Copy className="size-4" aria-hidden />} Copiar
        </Button>
        <Button
          variant="ghost"
          size="sm"
          loading={renew.isPending}
          onClick={async () => {
            if (!window.confirm('Gerar outro código? O atual deixa de valer; os edifícios já ligados continuam.')) return;
            await renew.mutateAsync().catch((e) => toast.error(errorMessage(e)));
          }}
        >
          <RefreshCw className="size-4" aria-hidden /> Gerar outro
        </Button>
      </div>
    </div>
  );
}
