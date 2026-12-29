import { useState, type ReactNode } from 'react';
import { Link, useNavigate, useParams } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import { ArrowLeft, CheckCircle2, FileText, Hammer, History, Pencil, Plus, ShieldCheck } from 'lucide-react';
import { CATEGORIES, CONDO_APPROVALS, PHOTO_STAGES, can, formatMoney, type Attachment, type PhotoStage, type RenovationDetail } from '@zelo/shared';
import { Button } from '@/components/ui/button';
import { Alert, Card, CardHeader } from '@/components/ui/misc';
import { Spinner } from '@/components/ui/spinner';
import { useToast } from '@/components/ui/toast';
import { propertyQuery } from '@/features/properties/queries';
import { formatIsoDate } from '@/features/properties/ui';
import { AttachmentGallery, InstantUpload } from '@/features/records/attachments';
import { RecordDialog } from '@/features/records/record-dialog';
import { CompleteDialog, PaymentDialog, RenovationDialog } from '@/features/renovations/forms';
import { renovationQuery, useRenovationAction, useSaveRenovation, useSetPhotoStage } from '@/features/renovations/queries';
import { BudgetBar, RenovationStatusBadge } from '@/features/renovations/ui';
import { errorMessage } from '@/lib/api';
import { cn } from '@/lib/cn';
import { usePageTitle } from '@/lib/page-title';

type DialogKind = 'edit' | 'payment' | 'complete' | null;

/** Uma reforma, do planejamento à conclusão: o que foi combinado, o que foi pago e as fotos. */
export function RenovationDetailPage() {
  const { renovationId } = useParams({ from: '/app/reformas/$renovationId' });
  const query = useQuery(renovationQuery(renovationId));
  const property = useQuery({ ...propertyQuery(query.data?.propertyId ?? ''), enabled: Boolean(query.data) });
  const [dialog, setDialog] = useState<DialogKind>(null);
  const [openRecord, setOpenRecord] = useState<string | null>(null);
  usePageTitle(query.data?.title);

  if (query.isPending) {
    return (
      <div className="flex justify-center py-16 text-brand-700">
        <Spinner className="size-6" label="Carregando reforma" />
      </div>
    );
  }
  if (query.isError) return <Alert tone="error">{errorMessage(query.error)}</Alert>;

  const r = query.data;
  const role = property.data?.role;
  const canEdit = role ? can(role, 'renovations.edit') : false;
  const canPay = canEdit && role ? can(role, 'finance.edit') : false;
  const open = r.status === 'planning' || r.status === 'in_progress';

  return (
    <>
      <Link
        to="/app/imoveis/$propertyId"
        params={{ propertyId: r.propertyId }}
        search={{ aba: 'reformas' }}
        className="mb-4 inline-flex items-center gap-1.5 text-sm font-semibold text-stone-600 hover:text-stone-900"
      >
        <ArrowLeft className="size-4" aria-hidden /> {property.data?.name ?? 'Imóvel'}
      </Link>
      <header className="mb-6 flex flex-wrap items-start gap-4">
        <span className="grid size-12 shrink-0 place-items-center rounded-xl bg-amber-50 text-amber-800">
          <Hammer className="size-6" aria-hidden />
        </span>
        <div className="min-w-0 flex-1">
          <h1 className="text-2xl font-bold tracking-tight text-stone-900 sm:text-[28px]">{r.title}</h1>
          <div className="mt-2 flex flex-wrap items-center gap-2 text-sm text-stone-500">
            <RenovationStatusBadge status={r.status} />
            <span>{CATEGORIES[r.category]}</span>
            {r.rooms.length > 0 && <span>· {r.rooms.map((x) => x.name).join(', ')}</span>}
          </div>
        </div>
        {canEdit && r.status !== 'canceled' && (
          <Button variant="secondary" size="sm" onClick={() => setDialog('edit')}>
            <Pencil className="size-4" aria-hidden /> Editar
          </Button>
        )}
      </header>

      <div className="space-y-6">
        <NextStep renovation={r} canEdit={canEdit} onComplete={() => setDialog('complete')} onOpenRecord={setOpenRecord} />

        {role && can(role, 'finance.view') && (
          <Card>
            <CardHeader
              title="Planejado × realizado"
              description="O orçamento contra o que já foi pago e o que está lançado a pagar. Os pagamentos entram em Gastos, na categoria Reforma."
              action={
                canPay &&
                r.status !== 'canceled' && (
                  <Button size="sm" variant="secondary" onClick={() => setDialog('payment')}>
                    <Plus className="size-4" aria-hidden /> Pagamento
                  </Button>
                )
              }
            />
            <div className="px-5 py-4 sm:px-6">
              <BudgetBar renovation={r} />
            </div>
            {r.payments.length > 0 && (
              <ul className="divide-y divide-stone-100 border-t border-stone-100">
                {r.payments.map((p) => (
                  <li key={p.id} className="flex items-center gap-3 px-5 py-3 text-sm sm:px-6">
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-medium text-stone-900">{p.title}</span>
                      <span className="text-[13px] text-stone-500">
                        {p.paidOn ? `Pago em ${formatIsoDate(p.paidOn)}` : `Vence em ${formatIsoDate(p.dueOn)}`}
                      </span>
                    </span>
                    {!p.paidOn && (
                      <span
                        className={cn(
                          'shrink-0 rounded-full px-2 py-0.5 text-[11px] font-semibold ring-1 ring-inset',
                          p.status === 'overdue' ? 'bg-red-50 text-red-800 ring-red-200' : 'bg-amber-50 text-amber-900 ring-amber-200',
                        )}
                      >
                        {p.status === 'overdue' ? 'Atrasado' : 'A pagar'}
                      </span>
                    )}
                    <span className={cn('shrink-0 font-semibold tabular-nums', p.paidOn ? 'text-stone-900' : 'text-stone-500')}>
                      {formatMoney(p.amountCents)}
                    </span>
                  </li>
                ))}
              </ul>
            )}
            {r.pendingCents > 0 && (
              <p className="border-t border-stone-100 px-5 py-3 text-[13px] text-stone-500 sm:px-6">
                Para pagar uma parcela, use as contas a pagar em{' '}
                <Link
                  to="/app/imoveis/$propertyId"
                  params={{ propertyId: r.propertyId }}
                  search={{ aba: 'gastos' }}
                  className="font-medium text-brand-700 hover:underline"
                >
                  Gastos
                </Link>
                .
              </p>
            )}
          </Card>
        )}

        <Photos renovation={r} canEdit={canEdit} />

        <Card>
          <CardHeader title="Obra" />
          <dl className="grid gap-x-6 gap-y-4 px-5 py-4 text-sm sm:grid-cols-2 sm:px-6">
            {r.scope && (
              <div className="sm:col-span-2">
                <dt className="text-stone-500">Escopo</dt>
                <dd className="mt-0.5 whitespace-pre-line text-stone-800">{r.scope}</dd>
              </div>
            )}
            <Detail label="Quem executa">{r.provider?.name ?? 'Não definido'}</Detail>
            <Detail label="Prazo">
              {r.plannedStartOn || r.plannedEndOn
                ? `${r.plannedStartOn ? formatIsoDate(r.plannedStartOn) : '?'} a ${r.plannedEndOn ? formatIsoDate(r.plannedEndOn) : '?'}`
                : 'Não definido'}
            </Detail>
            <Detail label="Responsável técnico">
              {r.technicalName ? `${r.technicalName}${r.technicalRegistry ? ` · ${r.technicalRegistry}` : ''}` : 'Não informado'}
            </Detail>
            <Detail label="ART/RRT">
              {r.artNumber ?? (r.artDocument ? '' : 'Não informada')}
              {r.artDocument && <DocLink propertyId={r.propertyId} title={r.artDocument.title} />}
            </Detail>
            <Detail label="Condomínio">
              <span className={cn(r.condoApproval === 'rejected' && 'text-red-700', r.condoApproval === 'pending' && 'text-amber-800')}>
                {CONDO_APPROVALS[r.condoApproval]}
                {r.condoDecidedOn && ` em ${formatIsoDate(r.condoDecidedOn)}`}
              </span>
              {r.condoDocument && <DocLink propertyId={r.propertyId} title={r.condoDocument.title} />}
            </Detail>
            {r.notes && (
              <div className="sm:col-span-2">
                <dt className="text-stone-500">Observações</dt>
                <dd className="mt-0.5 whitespace-pre-line text-stone-800">{r.notes}</dd>
              </div>
            )}
          </dl>
        </Card>

        {canEdit && <DangerZone renovation={r} open={open} />}
      </div>

      {dialog === 'edit' && <RenovationDialog propertyId={r.propertyId} renovation={r} onClose={() => setDialog(null)} />}
      {dialog === 'payment' && <PaymentDialog renovation={r} onClose={() => setDialog(null)} />}
      {dialog === 'complete' && <CompleteDialog renovation={r} onClose={() => setDialog(null)} onDone={() => undefined} />}
      <RecordDialog recordId={openRecord} onClose={() => setOpenRecord(null)} />
    </>
  );
}

function Detail({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <dt className="text-stone-500">{label}</dt>
      <dd className="mt-0.5 font-medium text-stone-800">{children}</dd>
    </div>
  );
}

function DocLink({ propertyId, title }: { propertyId: string; title: string }) {
  return (
    <Link
      to="/app/imoveis/$propertyId"
      params={{ propertyId }}
      search={{ aba: 'documentos' }}
      className="mt-1 flex items-center gap-1 text-[13px] font-medium text-brand-700 hover:underline"
    >
      <FileText className="size-3.5" aria-hidden /> {title}
    </Link>
  );
}

function NextStep({
  renovation: r,
  canEdit,
  onComplete,
  onOpenRecord,
}: {
  renovation: RenovationDetail;
  canEdit: boolean;
  onComplete: () => void;
  onOpenRecord: (id: string) => void;
}) {
  const save = useSaveRenovation(r.propertyId, r.id);
  const action = useRenovationAction(r.id);
  const toast = useToast();
  const run = async (fn: () => Promise<unknown>, ok: string) => {
    try {
      await fn();
      toast.success(ok);
    } catch (err) {
      toast.error(errorMessage(err));
    }
  };

  if (r.status === 'done' && r.record) {
    return (
      <Card className="flex flex-col items-start gap-3 px-5 py-4 ring-brand-200 sm:flex-row sm:items-center sm:px-6">
        <p className="flex min-w-0 flex-1 gap-2.5 text-sm text-stone-700">
          <CheckCircle2 className="mt-0.5 size-5 shrink-0 text-brand-700" aria-hidden />
          <span>
            Concluída{r.finishedOn && ` em ${formatIsoDate(r.finishedOn)}`}. Está no Histórico do imóvel
            {r.record.sealedAt ? ', selada.' : '; será selada em até 48 horas (até lá, dá para corrigir).'}
          </span>
        </p>
        <Button size="sm" variant="secondary" onClick={() => onOpenRecord(r.record!.id)}>
          {r.record.sealedAt ? <ShieldCheck className="size-4" aria-hidden /> : <History className="size-4" aria-hidden />} Ver o serviço
        </Button>
      </Card>
    );
  }
  if (!canEdit) return null;
  if (r.status === 'canceled') {
    return (
      <Card className="flex flex-wrap items-center gap-3 px-5 py-4 sm:px-6">
        <p className="min-w-0 flex-1 text-sm text-stone-600">Reforma cancelada. Os pagamentos feitos continuam em Gastos.</p>
        <Button
          size="sm"
          variant="secondary"
          loading={action.isPending}
          onClick={() => run(() => action.mutateAsync('reopen'), 'Reforma reaberta.')}
        >
          Reabrir
        </Button>
      </Card>
    );
  }
  return (
    <Card className="px-5 py-4 ring-brand-200 sm:px-6">
      <p className="text-xs font-semibold tracking-wide text-stone-500 uppercase">Próximo passo</p>
      <p className="mt-1 text-sm text-stone-700">
        {r.status === 'planning'
          ? 'Tire as fotos de antes ainda com tudo como está. Quando a obra começar, marque aqui.'
          : 'Junte as fotos de depois e conclua: a reforma vira um serviço selado no Histórico.'}
      </p>
      <div className="mt-3 flex flex-col gap-2 sm:flex-row">
        {r.status === 'planning' ? (
          <Button loading={save.isPending} onClick={() => run(() => save.mutateAsync({ status: 'in_progress' }), 'Obra começou.')}>
            <Hammer className="size-4" aria-hidden /> A obra começou
          </Button>
        ) : (
          <Button onClick={onComplete}>
            <CheckCircle2 className="size-4" aria-hidden /> Concluir reforma
          </Button>
        )}
      </div>
    </Card>
  );
}

const STAGE_HINT: Record<PhotoStage, string> = {
  before: 'Tudo como está, antes de quebrar: de vários ângulos.',
  during: 'O que vai ficar escondido: tubulação, fiação, impermeabilização.',
  after: 'O resultado, dos mesmos ângulos das fotos de antes.',
};

function Photos({ renovation: r, canEdit }: { renovation: RenovationDetail; canEdit: boolean }) {
  const upload = canEdit && r.status !== 'done';
  const setStage = useSetPhotoStage();
  const toast = useToast();
  const move = async (a: Attachment, stage: PhotoStage) => {
    try {
      await setStage.mutateAsync({ id: a.id, stage });
      toast.success(`Foto movida para “${PHOTO_STAGES[stage]}”.`);
    } catch (err) {
      toast.error(errorMessage(err));
    }
  };
  return (
    <Card>
      <CardHeader
        title="Fotos"
        description="As de antes e depois vão para o serviço no Histórico ao concluir e ficam seladas com ele. As da obra ficam aqui."
      />
      <div className="divide-y divide-stone-100">
        {(Object.keys(PHOTO_STAGES) as PhotoStage[]).map((stage) => {
          const files = r.attachments.filter((a) => (a.stage ?? 'during') === stage);
          return (
            <section key={stage} aria-label={`Fotos de ${PHOTO_STAGES[stage].toLowerCase()}`} className="space-y-3 px-5 py-4 sm:px-6">
              <h3 className="text-sm font-semibold text-stone-900">
                {PHOTO_STAGES[stage]} <span className="font-normal text-stone-400">{files.length}</span>
              </h3>
              {files.length === 0 && !upload && <p className="text-sm text-stone-500">Nenhuma foto.</p>}
              {/* Antes e depois de uma reforma concluída estão no serviço: só saem antes do selo, por lá. */}
              <AttachmentGallery attachments={files} canDelete={upload} onStageChange={upload ? move : undefined} />
              {upload && (
                <InstantUpload
                  propertyId={r.propertyId}
                  target={{ renovationId: r.id, stage }}
                  existingCount={files.length}
                  hint={STAGE_HINT[stage]}
                />
              )}
            </section>
          );
        })}
      </div>
    </Card>
  );
}

function DangerZone({ renovation: r, open }: { renovation: RenovationDetail; open: boolean }) {
  const action = useRenovationAction(r.id);
  const toast = useToast();
  const navigate = useNavigate();
  const paid = r.payments.some((p) => p.paidOn);
  if (r.status === 'done') return null;
  return (
    <div className="flex flex-wrap gap-2">
      {open && (
        <Button
          variant="ghost"
          size="sm"
          onClick={async () => {
            if (!window.confirm(`Cancelar “${r.title}”? Os pagamentos feitos continuam em Gastos.`)) return;
            try {
              await action.mutateAsync('cancel');
              toast.success('Reforma cancelada.');
            } catch (err) {
              toast.error(errorMessage(err));
            }
          }}
        >
          Cancelar reforma
        </Button>
      )}
      {!paid && (
        <Button
          variant="danger-outline"
          size="sm"
          onClick={async () => {
            if (!window.confirm(`Excluir “${r.title}”? As parcelas a pagar e as fotos saem junto.`)) return;
            try {
              await action.mutateAsync('delete');
              toast.success('Reforma excluída.');
              await navigate({ to: '/app/imoveis/$propertyId', params: { propertyId: r.propertyId }, search: { aba: 'reformas' } });
            } catch (err) {
              toast.error(errorMessage(err));
            }
          }}
        >
          Excluir
        </Button>
      )}
    </div>
  );
}
