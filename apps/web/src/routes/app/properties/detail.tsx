import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams, useSearch } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import { ArrowLeft, Check, ClipboardList, Download, FileText, ListChecks, MapPin, Plus, Users } from 'lucide-react';
import {
  can,
  roleDescription,
  roleLabel,
  PROPERTY_KIND_LABEL,
  PROPERTY_TRASH_DAYS,
  addDays,
  formatAddress,
  formatInterval,
  getTemplate,
  todayIn,
  trashPropertyInput,
  type MaintenanceTask,
  type Permission,
  type PropertyKind,
  type PropertySummary,
  type UpdatePropertyInput,
} from '@zelo/shared';
import { Button, buttonClass } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Field } from '@/components/ui/field';
import { Alert, Card, CardHeader } from '@/components/ui/misc';
import { Spinner } from '@/components/ui/spinner';
import { useToast } from '@/components/ui/toast';
import {
  FeaturePicker,
  IdentityFields,
  PropertyDetailsFields,
  formToIdentity,
  identityToForm,
  toPropertyInput,
  type IdentityFormValues,
  type PropertyFormValues,
} from '@/features/properties/property-form';
import {
  propertyQuery,
  propertyTasksQuery,
  useCreateTask,
  useTrashProperty,
  useUpdateProperty,
} from '@/features/properties/queries';
import { TaskDialog, TaskFormFields, useTaskForm } from '@/features/properties/task-dialog';
import { RainPrepCard } from '@/features/properties/rain-prep';
import { healthSentence, PassportDialog } from '@/features/properties/passport';
import { CategoryIcon, DueBadge, EmptyState, PassportRing, UpToDateChip } from '@/features/properties/ui';
import { DocumentsTab } from '@/features/documents/documents-tab';
import { WarrantiesSection } from '@/features/warranties/warranties-section';
import { IssuesTab } from '@/features/issues/issues-tab';
import { EquipmentTab } from '@/features/records/equipment-tab';
import { HistoryTab } from '@/features/records/history-tab';
import { ProvidersTab } from '@/features/records/providers-tab';
import { RoomsTab } from '@/features/rooms/rooms-tab';
import { meQuery } from '@/features/auth/queries';
import { DossierDialog } from '@/features/sharing/dossier';
import { useForm } from '@/lib/use-form';
import { FinanceTab } from '@/features/finance/finance-tab';
import { InsuranceTab } from '@/features/insurance/insurance-tab';
import { RenovationsTab } from '@/features/renovations/ui';
import { LeaseTab } from '@/features/leases/lease-tab';
import { InspectionsTab } from '@/features/leases/inspections-tab';
import { TenantPropertyPage } from '@/features/leases/tenancy';
import { LeaveCard, OwnershipCard, PeopleDialog, TransferCard } from '@/features/sharing/people';
import { BuildingTab } from '@/features/buildings/building-tab';
import { HealthTab } from '@/features/buildings/health-tab';
import { MeetingsTab } from '@/features/buildings/meetings-tab';
import { ManagerHandoverCard, UnitsTab } from '@/features/buildings/units-tab';
import { AdministrationTab } from '@/features/organizations/administration-tab';
import { ApiError, errorMessage } from '@/lib/api';
import { cn } from '@/lib/cn';
import { formatDate } from '@/lib/format';
import { usePageTitle } from '@/lib/page-title';

/** As abas do imóvel e a permissão que cada uma pede. */
const TABS = [
  // Só no edifício: a saúde abre a página, e as assembleias ficam ao lado dos documentos.
  ['saude', 'Saúde', 'property.view'],
  ['plano', 'Plano', 'plan.view'],
  ['solicitacoes', 'Solicitações', 'issues.view'],
  ['historico', 'Histórico', 'records.view'],
  ['documentos', 'Documentos', 'documents.view'],
  ['assembleias', 'Assembleias', 'documents.view'],
  ['gastos', 'Gastos', 'finance.view'],
  ['seguros', 'Seguros', 'insurance.view'],
  ['reformas', 'Reformas', 'renovations.view'],
  ['locacao', 'Locação', 'leases.view'],
  ['vistorias', 'Vistorias', 'inspections.view'],
  ['ambientes', 'Ambientes', 'rooms.view'],
  ['equipamentos', 'Equipamentos', 'equipment.view'],
  ['prestadores', 'Prestadores', 'providers.view'],
  // Só no edifício: as unidades. Só na unidade: o painel do edifício ligado.
  ['unidades', 'Unidades', 'property.view'],
  ['edificio', 'Edifício', 'building.view'],
  // Só no edifício: a administradora (docs/ADMINISTRADORAS.md).
  ['administradora', 'Administradora', 'members.view'],
  ['sobre', 'Sobre o imóvel', 'property.view'],
] as const satisfies readonly (readonly [string, string, Permission])[];

/** O edifício não tem locação nem painel de edifício; a unidade não tem a lista de unidades. */
const HIDDEN_FOR: Record<'building' | 'unit', readonly string[]> = {
  building: ['locacao', 'edificio'],
  unit: ['unidades', 'saude', 'assembleias', 'administradora'],
};
const BUILDING_TAB_LABEL: Record<string, string> = { ambientes: 'Áreas comuns', sobre: 'Sobre o edifício', reformas: 'Obras' };

export function PropertyDetailPage() {
  const { propertyId } = useParams({ from: '/app/imoveis/$propertyId' });
  const { aba, abrir } = useSearch({ from: '/app/imoveis/$propertyId' });
  const navigate = useNavigate();
  const property = useQuery(propertyQuery(propertyId));
  // No celular as abas não cabem: rola a barra até a aba aberta (links diretos, avisos).
  const navRef = useRef<HTMLElement>(null);
  useEffect(() => {
    const nav = navRef.current;
    const active = nav?.querySelector<HTMLElement>('[aria-current="page"]');
    if (nav && active) nav.scrollLeft = active.offsetLeft - nav.clientWidth / 2 + active.clientWidth / 2;
  }, [aba, property.data?.id]);
  usePageTitle(property.data?.name ?? (property.isError ? 'Imóvel não encontrado' : 'Imóvel'));
  const [dialog, setDialogState] = useState<'people' | 'dossier' | 'passport' | null>(
    abrir === 'pessoas' ? 'people' : abrir === 'dossie' ? 'dossier' : abrir === 'passaporte' ? 'passport' : null,
  );
  function setDialog(next: 'people' | 'dossier' | 'passport' | null) {
    setDialogState(next);
    // Ao fechar, tira o atalho da URL para não reabrir ao voltar.
    if (next === null && abrir) void navigate({ to: '.', search: (s) => ({ ...s, abrir: undefined }), replace: true });
  }

  if (property.isPending) {
    return (
      <div className="flex justify-center py-20 text-brand-700">
        <Spinner className="size-8" label="Carregando imóvel" />
      </div>
    );
  }
  if (property.isError) {
    return (
      <div className="mx-auto max-w-md py-16">
        <Alert tone="error" title="Não foi possível abrir o imóvel">
          {errorMessage(property.error)}
        </Alert>
        <Link to="/app/imoveis" className="mt-4 inline-block font-semibold text-brand-700 hover:underline">
          Voltar para Imóveis
        </Link>
      </div>
    );
  }

  const p = property.data;
  if (p.historyUntil) return <SoldPropertyPage property={p} soldAt={p.historyUntil} />;
  if (p.role === 'tenant') return <TenantPropertyPage property={p} tab={aba} />;
  // Só as abas que o papel alcança (o profissional não tem Gastos, Seguros nem Locação).
  const isBuilding = p.kind === 'building';
  const hidden = HIDDEN_FOR[isBuilding ? 'building' : 'unit'];
  const tabs = TABS.filter(([key, , permission]) => can(p.role, permission) && !hidden.includes(key)).map(
    ([key, label, permission]) => [key, (isBuilding && BUILDING_TAB_LABEL[key]) || label, permission] as const,
  );
  const tab = tabs.some(([key]) => key === aba) ? aba! : isBuilding ? 'saude' : 'plano';

  return (
    <>
      <Link
        to="/app/imoveis"
        className="mb-4 inline-flex items-center gap-1.5 text-sm font-medium text-stone-600 hover:text-stone-900"
      >
        <ArrowLeft className="size-4" aria-hidden /> Imóveis
      </Link>

      <div className="mb-6 flex flex-wrap items-center gap-4">
        <button
          type="button"
          onClick={() => setDialog('passport')}
          className="shrink-0 rounded-full focus-visible:ring-2 focus-visible:ring-brand-500 focus-visible:ring-offset-2 focus-visible:outline-none"
          aria-haspopup="dialog"
          title="Ver o que falta no passaporte"
        >
          <PassportRing value={p.passport.percent} size={64} caption />
        </button>
        <div className="min-w-0 flex-1">
          <h1 className="truncate text-2xl font-bold tracking-tight text-stone-900 sm:text-[28px]">{p.name}</h1>
          <p className="mt-1 flex flex-wrap items-center gap-x-2 text-sm text-stone-600">
            {PROPERTY_KIND_LABEL[p.kind]}
            {(p.city || p.state || p.identity.street) && (
              <span className="inline-flex min-w-0 items-center gap-1">
                <MapPin className="size-3.5 shrink-0" aria-hidden />
                <span className="truncate">{[formatAddress(p.identity), [p.city, p.state].filter(Boolean).join('/')].filter(Boolean).join(' · ')}</span>
              </span>
            )}
          </p>
          {/* Os dois números juntos, cada um com nome: o que está guardado e como anda o plano. */}
          <p className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-stone-600">
            <button
              type="button"
              onClick={() => setDialog('passport')}
              className="text-left underline-offset-2 hover:text-stone-900 hover:underline"
            >
              <ListChecks className="mr-1 inline size-3.5 -translate-y-px" aria-hidden />
              {healthSentence(p)}
            </button>
            {p.stats.overdue > 0 && <UpToDateChip stats={p.stats} />}
          </p>
        </div>
        <div className="flex w-full gap-2 sm:w-auto">
          {can(p.role, 'members.view') && (
            <Button variant="secondary" className="flex-1 sm:flex-none" onClick={() => setDialog('people')}>
              <Users className="size-4" aria-hidden />
              {p.memberCount > 1 ? `${p.memberCount} pessoas` : 'Compartilhar'}
            </Button>
          )}
          {can(p.role, 'dossiers.manage') && (
            <Button variant="secondary" className="flex-1 sm:flex-none" onClick={() => setDialog('dossier')}>
              <FileText className="size-4" aria-hidden /> Dossiê PDF
            </Button>
          )}
        </div>
      </div>
      {isBuilding && (
        <p className="-mt-3 mb-5 text-sm text-stone-500">
          {p.role === 'owner'
            ? 'Você é o síndico deste edifício no Zelo'
            : `${roleLabel(p.role, 'building')} deste edifício · ${roleDescription(p.role, 'building').toLowerCase()}`}
        </p>
      )}
      {!isBuilding && p.role !== 'owner' && (
        <p className="-mt-3 mb-5 text-sm text-stone-500">
          {p.role === 'professional'
            ? 'Você cuida deste imóvel como profissional · o financeiro, os seguros e a locação ficam com o proprietário'
            : `Compartilhado com você · ${p.role === 'editor' ? 'você pode registrar serviços' : 'acesso só de leitura'}`}
        </p>
      )}
      <PeopleDialog property={p} open={dialog === 'people'} onClose={() => setDialog(null)} />
      <PassportDialog
        property={p}
        open={dialog === 'passport'}
        onClose={() => setDialog(null)}
        onLeave={() => setDialogState(null)}
      />
      {can(p.role, 'dossiers.manage') && <DossierDialog property={p} open={dialog === 'dossier'} onClose={() => setDialog(null)} />}

      <nav
        ref={navRef}
        className="-mx-4 mb-6 flex gap-1 overflow-x-auto border-b border-stone-200 px-4 [scrollbar-width:none] sm:mx-0 sm:px-0"
        aria-label="Seções do imóvel"
      >
        {tabs.map(([key, label]) => (
          <Link
            key={key}
            to="/app/imoveis/$propertyId"
            params={{ propertyId }}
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

      {tab === 'saude' && (
        <HealthTab buildingId={p.id} report={['owner', 'editor', 'viewer'].includes(p.role) ? p.name : undefined} />
      )}
      {tab === 'assembleias' && <MeetingsTab buildingId={p.id} canEdit={can(p.role, 'documents.edit')} />}
      {tab === 'administradora' && <AdministrationTab buildingId={p.id} canManage={can(p.role, 'members.manage')} />}
      {tab === 'plano' && <PlanTab property={p} canEdit={can(p.role, 'plan.edit')} />}
      {tab === 'solicitacoes' && <IssuesTab propertyId={p.id} canEdit={can(p.role, 'issues.edit')} />}
      {tab === 'historico' && <HistoryTab propertyId={p.id} canEdit={can(p.role, 'records.edit')} />}
      {tab === 'documentos' && (
        <>
          <WarrantiesSection propertyId={p.id} handoverDate={p.handoverDate} canEdit={can(p.role, 'documents.edit')} />
          <DocumentsTab propertyId={p.id} kind={p.kind} canEdit={can(p.role, 'documents.edit')} />
        </>
      )}
      {tab === 'gastos' && <FinanceTab propertyId={p.id} canEdit={can(p.role, 'finance.edit')} />}
      {tab === 'seguros' && <InsuranceTab propertyId={p.id} canEdit={can(p.role, 'insurance.edit')} />}
      {tab === 'reformas' && <RenovationsTab propertyId={p.id} canEdit={can(p.role, 'renovations.edit')} />}
      {tab === 'locacao' && <LeaseTab propertyId={p.id} role={p.role} />}
      {tab === 'vistorias' && <InspectionsTab propertyId={p.id} canEdit={can(p.role, 'inspections.edit')} />}
      {tab === 'ambientes' && (
        <RoomsTab propertyId={p.id} kind={p.kind} features={p.features} canEdit={can(p.role, 'rooms.edit')} />
      )}
      {tab === 'equipamentos' && <EquipmentTab propertyId={p.id} canEdit={can(p.role, 'equipment.edit')} />}
      {tab === 'prestadores' && <ProvidersTab propertyId={p.id} canEdit={can(p.role, 'providers.edit')} />}
      {tab === 'unidades' && <UnitsTab buildingId={p.id} canEdit={can(p.role, 'property.edit')} />}
      {tab === 'edificio' && <BuildingTab propertyId={p.id} canLink={can(p.role, 'building.link')} />}
      {tab === 'sobre' && <AboutTab property={p} canEdit={can(p.role, 'property.edit')} />}
    </>
  );
}

/**
 * Quem vendeu o imóvel e escolheu continuar vendo o histórico: só os serviços registrados até a
 * venda e as datas de passagem de dono. Nada do que o novo proprietário faz depois.
 */
function SoldPropertyPage({ property, soldAt }: { property: PropertySummary; soldAt: string }) {
  const me = useQuery(meQuery);
  return (
    <>
      <Link
        to="/app/imoveis"
        className="mb-4 inline-flex items-center gap-1.5 text-sm font-medium text-stone-600 hover:text-stone-900"
      >
        <ArrowLeft className="size-4" aria-hidden /> Imóveis
      </Link>
      <div className="mb-5">
        <h1 className="truncate text-2xl font-bold tracking-tight text-stone-900 sm:text-[28px]">{property.name}</h1>
        <p className="mt-1 text-sm text-stone-600">{PROPERTY_KIND_LABEL[property.kind]} · histórico até a venda</p>
      </div>
      <Alert tone="info" title={`Você vendeu este imóvel em ${formatDate(soldAt)}`} className="mb-6">
        Você continua vendo, só para consulta, os serviços registrados até essa data. O que o novo
        proprietário registra, o plano, os documentos, os gastos e os avisos do imóvel não aparecem mais
        para você.
      </Alert>
      <HistoryTab propertyId={property.id} canEdit={false} historyOnly />
      <div className="mt-8 space-y-6">
        <OwnershipCard property={property} />
        {me.data && <LeaveCard property={property} userId={me.data.id} />}
      </div>
    </>
  );
}

function PlanTab({ property, canEdit }: { property: PropertySummary; canEdit: boolean }) {
  const [showPaused, setShowPaused] = useState(false);
  const [openTask, setOpenTask] = useState<{ id: string; mode: 'view' | 'complete' } | null>(null);
  const [creating, setCreating] = useState(false);
  const tasks = useQuery(propertyTasksQuery(property.id, showPaused));
  const today = todayIn();

  const groups = useMemo(() => {
    const list = tasks.data ?? [];
    const in30 = addDays(today, 30);
    return [
      { key: 'overdue', title: 'Atrasadas', items: list.filter((t) => t.active && t.status === 'overdue') },
      {
        key: 'soon',
        title: 'Próximos 30 dias',
        items: list.filter((t) => t.active && t.status !== 'overdue' && t.nextDueDate <= in30),
      },
      { key: 'later', title: 'Mais adiante', items: list.filter((t) => t.active && t.nextDueDate > in30) },
      { key: 'paused', title: 'Pausadas', items: list.filter((t) => !t.active) },
    ].filter((g) => g.items.length > 0);
  }, [tasks.data, today]);

  return (
    <>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <label className="inline-flex items-center gap-2 text-sm text-stone-600">
          <input
            type="checkbox"
            className="size-4 accent-brand-700"
            checked={showPaused}
            onChange={(e) => setShowPaused(e.target.checked)}
          />
          Mostrar pausadas
        </label>
        {canEdit && (
          <Button variant="secondary" size="sm" onClick={() => setCreating(true)}>
            <Plus className="size-4" aria-hidden /> Nova tarefa
          </Button>
        )}
      </div>

      {tasks.isPending ? (
        <div className="flex justify-center py-16 text-brand-700">
          <Spinner className="size-6" label="Carregando plano" />
        </div>
      ) : tasks.isError ? (
        <Alert tone="error">{errorMessage(tasks.error)}</Alert>
      ) : groups.length === 0 ? (
        <Card>
          <EmptyState icon={ClipboardList} title="Nenhuma tarefa no plano">
            Marque o que existe no imóvel na aba “Sobre o imóvel” ou crie uma tarefa própria.
          </EmptyState>
        </Card>
      ) : (
        <div className="space-y-6">
          <RainPrepCard state={property.state} tasks={tasks.data ?? []} today={today} canEdit={canEdit} />
          {groups.map((g) => (
            <section key={g.key} aria-labelledby={`group-${g.key}`}>
              <h2
                id={`group-${g.key}`}
                className={cn(
                  'mb-2 text-xs font-semibold tracking-wide uppercase',
                  g.key === 'overdue' ? 'text-red-700' : 'text-stone-500',
                )}
              >
                {g.title} · {g.items.length}
              </h2>
              <Card>
                <ul className="divide-y divide-stone-100">
                  {g.items.map((task) => (
                    <TaskRow
                      key={task.id}
                      task={task}
                      today={today}
                      canEdit={canEdit}
                      onOpen={() => setOpenTask({ id: task.id, mode: 'view' })}
                      onComplete={() => setOpenTask({ id: task.id, mode: 'complete' })}
                    />
                  ))}
                </ul>
              </Card>
            </section>
          ))}
        </div>
      )}

      <TaskDialog taskId={openTask?.id ?? null} initialMode={openTask?.mode} onClose={() => setOpenTask(null)} />
      <NewTaskDialog propertyId={property.id} open={creating} onClose={() => setCreating(false)} />
    </>
  );
}

function TaskRow({
  task,
  today,
  canEdit,
  onOpen,
  onComplete,
}: {
  task: MaintenanceTask;
  today: string;
  canEdit: boolean;
  onOpen: () => void;
  onComplete: () => void;
}) {
  return (
    <li className="flex items-center gap-3 px-4 py-3.5 sm:px-5">
      <button type="button" onClick={onOpen} className="flex min-w-0 flex-1 items-center gap-3 text-left">
        <CategoryIcon category={task.category} />
        <span className="min-w-0 flex-1">
          <span className={cn('block font-medium', task.active ? 'text-stone-900' : 'text-stone-500')}>
            {task.title}
          </span>
          <span className="mt-0.5 block text-sm text-stone-500">
            {formatInterval(task.intervalValue, task.intervalUnit)}
            {task.templateKey && getTemplate(task.templateKey)?.checkRules && (
              <span className="text-amber-700"> · confirme a periodicidade</span>
            )}
            {task.lastDoneOn && ' · já registrada'}
          </span>
        </span>
        {task.active && (
          <span className="hidden sm:block">
            <DueBadge date={task.nextDueDate} status={task.status} today={today} />
          </span>
        )}
      </button>
      {canEdit && task.active && (
        <button
          type="button"
          title="Marcar como feita"
          aria-label={`Marcar "${task.title}" como feita`}
          onClick={onComplete}
          className="grid size-10 shrink-0 place-items-center rounded-full text-stone-400 ring-1 ring-stone-200 transition-colors hover:bg-brand-50 hover:text-brand-700 hover:ring-brand-300"
        >
          <Check className="size-5" aria-hidden />
        </button>
      )}
    </li>
  );
}

function NewTaskDialog({ propertyId, open, onClose }: { propertyId: string; open: boolean; onClose: () => void }) {
  const toast = useToast();
  const create = useCreateTask(propertyId);
  const initial = {
    title: '',
    description: '',
    category: 'other' as const,
    responsible: 'owner' as const,
    intervalValue: '1',
    intervalUnit: 'year' as const,
    nextDueDate: addDays(todayIn(), 30),
  };
  const form = useTaskForm(initial, async (data) => {
    await create.mutateAsync(data);
    toast.success('Tarefa criada.');
    form.reset(initial);
    onClose();
  });

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => !o && onClose()}
      title="Nova tarefa"
      description="Para algo específico do seu imóvel que não está no plano sugerido."
    >
      <form onSubmit={form.handleSubmit} noValidate className="space-y-5">
        {form.formError && <Alert tone="error">{form.formError}</Alert>}
        <TaskFormFields form={form} />
        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <Button variant="secondary" onClick={onClose}>
            Cancelar
          </Button>
          <Button type="submit" loading={form.submitting}>
            Criar tarefa
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

function AboutTab({ property, canEdit }: { property: PropertySummary; canEdit: boolean }) {
  const toast = useToast();
  const navigate = useNavigate();
  const update = useUpdateProperty(property.id);
  const me = useQuery(meQuery);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [identity, setIdentity] = useState<IdentityFormValues>(() => identityToForm(property.identity));
  const [values, setValues] = useState<PropertyFormValues>({
    name: property.name,
    kind: property.kind,
    city: property.city ?? '',
    state: property.state ?? '',
    builtYear: property.builtYear ? String(property.builtYear) : '',
    handoverDate: property.handoverDate ?? '',
    features: property.features as PropertyFormValues['features'],
  });

  function set<K extends keyof PropertyFormValues>(key: K, value: PropertyFormValues[K]) {
    setValues((v) => ({ ...v, [key]: value }));
    setErrors(({ [key]: _removed, ...rest }) => rest);
  }

  async function save(e: React.FormEvent) {
    e.preventDefault();
    try {
      const before = property.stats.total;
      const updated = await update.mutateAsync({ ...toPropertyInput(values), ...formToIdentity(identity) } as UpdatePropertyInput);
      const diff = updated.stats.total - before;
      toast.success(
        diff > 0
          ? `Salvo. ${diff} ${diff === 1 ? 'manutenção nova entrou' : 'manutenções novas entraram'} no plano.`
          : diff < 0
            ? `Salvo. ${-diff} ${diff === -1 ? 'manutenção foi pausada' : 'manutenções foram pausadas'}.`
            : 'Imóvel atualizado.',
      );
    } catch (err) {
      if (err instanceof ApiError && err.fields) setErrors(err.fields);
      else toast.error(errorMessage(err));
    }
  }

  return (
    <div className="space-y-6">
      <form onSubmit={save} noValidate className="space-y-6">
        <fieldset disabled={!canEdit} className="space-y-6">
          <Card>
            <CardHeader title="Dados do imóvel" />
            <div className="p-5 sm:p-6">
              <PropertyDetailsFields values={values} errors={errors} set={set} editing />
            </div>
          </Card>
          <Card>
            <CardHeader
              title="Identificação"
              description="O que cartório, prefeitura ou um comprador perguntam. Tudo opcional, e só quem tem acesso ao imóvel vê."
            />
            <div className="p-5 sm:p-6">
              <IdentityFields
                values={identity}
                errors={errors}
                kind={values.kind}
                set={(key, value) => {
                  setIdentity((v) => ({ ...v, [key]: value }));
                  setErrors(({ [key]: _removed, ...rest }) => rest);
                }}
              />
            </div>
          </Card>
          <Card>
            <CardHeader
              title="O que existe no imóvel"
              description="Ao marcar um item, as manutenções dele entram no plano. Ao desmarcar, elas são pausadas, e o histórico é mantido."
            />
            <div className="p-5 sm:p-6">
              <FeaturePicker value={values.features} onChange={(f) => set('features', f)} kind={(values.kind || 'apartment') as PropertyKind} />
            </div>
          </Card>
        </fieldset>
        {canEdit && (
          <div className="flex justify-end">
            <Button type="submit" size="lg" loading={update.isPending}>
              Salvar alterações
            </Button>
          </div>
        )}
      </form>

      {property.kind !== 'building' && can(property.role, 'ownership.view') && <OwnershipCard property={property} />}
      {property.kind !== 'building' && can(property.role, 'transfer.manage') && <TransferCard property={property} />}
      {property.kind === 'building' && can(property.role, 'members.manage') && <ManagerHandoverCard property={property} />}
      {property.role !== 'owner' && me.data && <LeaveCard property={property} userId={me.data.id} />}

      {can(property.role, 'property.export') && <ExportCard property={property} />}
      {can(property.role, 'property.delete') && <TrashCard property={property} />}
    </div>
  );
}

/** Portabilidade: tudo o que o dono vê no Zelo, em JSON, com os arquivos, num ZIP. */
function ExportCard({ property }: { property: PropertySummary }) {
  return (
    <Card>
      <CardHeader
        title="Seus dados"
        description="Baixe tudo deste imóvel num arquivo ZIP: plano, histórico com os selos, documentos, gastos, reformas, locação, vistorias e todos os arquivos, com o SHA-256 de cada um. Os dados são seus e podem ir com você para onde quiser."
      />
      <div className="p-5 sm:p-6">
        <a className={buttonClass({ variant: 'secondary', size: 'sm' })} href={`/api/properties/${property.id}/export`} download>
          <Download className="size-4" aria-hidden /> Baixar todos os dados (ZIP)
        </a>
      </div>
    </Card>
  );
}

/** Excluir manda para a lixeira: some para todos e pode ser restaurado por PROPERTY_TRASH_DAYS dias. */
function TrashCard({ property }: { property: PropertySummary }) {
  const toast = useToast();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const trash = useTrashProperty(property.id);
  const others = property.memberCount - 1;
  const form = useForm({
    schema: trashPropertyInput,
    initial: { password: '' },
    onSubmit: async (data) => {
      await trash.mutateAsync(data);
      toast.success(`Imóvel movido para a lixeira. Você pode restaurá-lo em até ${PROPERTY_TRASH_DAYS} dias.`);
      await navigate({ to: '/app/imoveis', replace: true });
    },
  });
  return (
    <Card className="ring-red-200">
      <CardHeader
        title="Excluir imóvel"
        description={`Vai para a lixeira por ${PROPERTY_TRASH_DAYS} dias, e você pode restaurá-lo nesse prazo. Depois, a exclusão é definitiva.`}
        action={
          <Button
            variant="danger-outline"
            onClick={() => {
              form.reset();
              setOpen(true);
            }}
          >
            Excluir imóvel
          </Button>
        }
      />
      <Dialog
        open={open}
        onOpenChange={setOpen}
        title={`Excluir “${property.name}”?`}
        description={`O imóvel vai para a lixeira. Por ${PROPERTY_TRASH_DAYS} dias, nada é apagado e você pode restaurá-lo; depois, o plano, o histórico, os equipamentos e todos os arquivos são apagados de vez.`}
      >
        <form onSubmit={form.handleSubmit} noValidate className="space-y-5">
          {form.formError && <Alert tone="error">{form.formError}</Alert>}
          <ul className="list-disc space-y-1 pl-5 text-sm text-stone-600">
            <li>
              {others > 0
                ? `${others === 1 ? 'A outra pessoa com acesso perde' : `As outras ${others} pessoas com acesso perdem`} o acesso enquanto ele estiver na lixeira.`
                : 'Ninguém mais tem acesso a este imóvel.'}
            </li>
            <li>Convites pendentes são cancelados, e os avisos do imóvel somem.</li>
            <li>Os links públicos dos dossiês ficam indisponíveis; quem tem um PDF continua podendo conferir a autenticidade.</li>
          </ul>
          <Field label="Sua senha" type="password" autoComplete="current-password" autoFocus {...form.field('password')} />
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <Button variant="secondary" onClick={() => setOpen(false)}>
              Cancelar
            </Button>
            <Button type="submit" variant="danger" loading={form.submitting}>
              Mover para a lixeira
            </Button>
          </div>
        </form>
      </Dialog>
    </Card>
  );
}
