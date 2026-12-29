import { useState, type ReactNode } from 'react';
import { Link, useParams } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import {
  ArrowLeft,
  Ban,
  CalendarClock,
  CheckCircle2,
  CircleDot,
  FileText,
  History,
  MessageSquare,
  Pencil,
  Play,
  Plus,
  RotateCcw,
  Send,
  ThumbsDown,
  ThumbsUp,
  Trash2,
  Wallet,
  ShieldCheck,
} from 'lucide-react';
import { z } from 'zod';
import {
  can,
  ACTIVE_ISSUE_STATUSES,
  CATEGORIES,
  INCIDENT_CAUSES,
  ISSUE_STATUSES,
  ISSUE_STATUS_HINTS,
  QUOTE_STATUSES,
  formatMoney,
  isActiveIssue,
  isoDateSchema,
  todayIn,
  type ActiveIssueStatus,
  type IssueDetail,
  type IssueEvent,
  type IssueQuote,
  type IssueStatus,
} from '@zelo/shared';
import { Button, buttonClass } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Field, SelectField, TextareaField } from '@/components/ui/field';
import { Alert, Card, CardHeader } from '@/components/ui/misc';
import { Spinner } from '@/components/ui/spinner';
import { useToast } from '@/components/ui/toast';
import { IssueFormDialog } from '@/features/issues/issue-form';
import { issueQuery, useIssueAction } from '@/features/issues/queries';
import { ResolveForm } from '@/features/issues/resolve-form';
import { IncidentBadge, IssueStatusBadge, PriorityBadge, occurredText, scheduleText } from '@/features/issues/ui';
import { ClaimStatusBadge } from '@/features/insurance/insurance-tab';
import { OpenClaimDialog } from '@/features/insurance/forms';
import { insuranceQuery } from '@/features/insurance/queries';
import { propertyQuery } from '@/features/properties/queries';
import { CategoryIcon, formatIsoDate } from '@/features/properties/ui';
import { AttachmentGallery, InstantUpload } from '@/features/records/attachments';
import { ProviderSelect, moneyText } from '@/features/records/fields';
import { RecordDialog } from '@/features/records/record-dialog';
import { formatDateTime } from '@/features/records/seal';
import { errorMessage } from '@/lib/api';
import { cn } from '@/lib/cn';
import { usePageTitle } from '@/lib/page-title';
import { useForm } from '@/lib/use-form';

type DialogKind = 'edit' | 'quote' | 'complete' | 'register' | 'cancel' | 'claim' | null;

/** Uma solicitação, do pedido até a conclusão. */
export function RequestDetailPage() {
  const { issueId } = useParams({ from: '/app/solicitacoes/$issueId' });
  const query = useQuery(issueQuery(issueId));
  const property = useQuery({ ...propertyQuery(query.data?.propertyId ?? ''), enabled: Boolean(query.data) });
  const [dialog, setDialog] = useState<DialogKind>(null);
  const [openRecord, setOpenRecord] = useState<string | null>(null);
  usePageTitle(query.data?.title);

  if (query.isPending) {
    return (
      <div className="flex justify-center py-16 text-brand-700">
        <Spinner className="size-6" label="Carregando solicitação" />
      </div>
    );
  }
  if (query.isError) {
    return (
      <>
        <BackLink />
        <Alert tone="error">{errorMessage(query.error)}</Alert>
      </>
    );
  }

  const issue = query.data;
  const canEdit = property.data ? can(property.data.role, 'issues.edit') : false;
  // Quem abriu (o inquilino) acompanha: anota e junta fotos, sem orçamento nem mudança de situação.
  const canFollow = canEdit || (property.data ? can(property.data.role, 'issues.report') : false);
  const active = isActiveIssue(issue.status);
  const today = todayIn();

  return (
    <>
      <BackLink />
      <header className="mb-6 flex flex-wrap items-start gap-4">
        <CategoryIcon category={issue.category} className="size-12" />
        <div className="min-w-0 flex-1">
          <h1 className="text-2xl font-bold tracking-tight text-stone-900 sm:text-[28px]">{issue.title}</h1>
          <div className="mt-2 flex flex-wrap items-center gap-2 text-sm text-stone-500">
            <IssueStatusBadge status={issue.status} />
            {issue.kind === 'incident' && <IncidentBadge />}
            <PriorityBadge priority={issue.priority} />
            <Link
              to="/app/imoveis/$propertyId"
              params={{ propertyId: issue.propertyId }}
              search={{ aba: 'solicitacoes' }}
              className="font-medium text-stone-600 hover:text-brand-700 hover:underline"
            >
              {issue.propertyName}
            </Link>
            <span>
              Notado em {formatIsoDate(issue.requestedOn)}
              {issue.createdByName && ` · anotado por ${issue.createdByName}`}
              {issue.unitName && ` · ${issue.unitName}`}
            </span>
          </div>
        </div>
        {canEdit && active && (
          <Button variant="secondary" size="sm" onClick={() => setDialog('edit')}>
            <Pencil className="size-4" aria-hidden /> Editar
          </Button>
        )}
      </header>

      <div className="space-y-6">
        <NextStep issue={issue} canEdit={canEdit} onDialog={setDialog} onOpenRecord={setOpenRecord} />

        {issue.kind === 'incident' && (
          <IncidentCard issue={issue} canClaim={property.data ? can(property.data.role, 'insurance.edit') : false} onClaim={() => setDialog('claim')} />
        )}

        <Card>
          <CardHeader title="Detalhes" />
          <dl className="grid gap-x-6 gap-y-4 px-5 py-4 text-sm sm:grid-cols-2 sm:px-6">
            <Detail label="Categoria">{CATEGORIES[issue.category]}</Detail>
            <Detail label="Prestador">{issue.provider?.name ?? 'Ainda não definido'}</Detail>
            {issue.equipment && <Detail label="Equipamento">{issue.equipment.name}</Detail>}
            {issue.room && <Detail label="Ambiente">{issue.room.name}</Detail>}
            <Detail label="Data marcada">
              {issue.scheduledOn ? (
                <span className={cn('inline-flex items-center gap-1', active && issue.scheduledOn < today && 'font-medium text-red-700')}>
                  <CalendarClock className="size-4" aria-hidden />
                  {active ? scheduleText(issue.scheduledOn, today) : formatIsoDate(issue.scheduledOn)}
                </span>
              ) : (
                'Nenhuma'
              )}
            </Detail>
            {issue.description && (
              <div className="sm:col-span-2">
                <dt className="text-stone-500">Descrição</dt>
                <dd className="mt-0.5 whitespace-pre-line text-stone-800">{issue.description}</dd>
              </div>
            )}
          </dl>
        </Card>

        {/* Orçamentos são dinheiro do dono: quem não vê o financeiro (o profissional) não os vê. */}
        {property.data && can(property.data.role, 'issues.view') && can(property.data.role, 'finance.view') && (
          <QuotesSection issue={issue} canEdit={canEdit && active} onAdd={() => setDialog('quote')} />
        )}

        <Card>
          <CardHeader
            title="Fotos e documentos"
            description="Fotos do problema, orçamentos em PDF, conversas salvas. Ficam só aqui na solicitação."
          />
          <div className="space-y-4 px-5 py-4 sm:px-6">
            {issue.attachments.length === 0 && !canFollow && <p className="text-sm text-stone-500">Nenhum arquivo.</p>}
            <AttachmentGallery attachments={issue.attachments} canDelete={canEdit} />
            {canFollow && (
              <InstantUpload propertyId={issue.propertyId} target={{ issueId: issue.id }} existingCount={issue.attachments.length} />
            )}
          </div>
        </Card>

        <Timeline issue={issue} canEdit={canFollow} />
      </div>

      <IssueFormDialog open={dialog === 'edit'} onClose={() => setDialog(null)} issue={issue} />
      {dialog === 'claim' && <ClaimFromIssue issue={issue} onClose={() => setDialog(null)} />}
      <Dialog
        open={dialog === 'quote'}
        onOpenChange={(o) => !o && setDialog(null)}
        title="Adicionar orçamento"
        description="Anote cada orçamento que receber. Depois é só comparar e aprovar um."
      >
        {dialog === 'quote' && <QuoteForm issue={issue} onDone={() => setDialog(null)} />}
      </Dialog>
      <Dialog
        open={dialog === 'complete'}
        onOpenChange={(o) => !o && setDialog(null)}
        title="O serviço terminou?"
        description="Você pode guardar o serviço no histórico do imóvel agora, com o valor pago, a garantia e o comprovante. Ou só concluir e registrar depois."
      >
        {dialog === 'complete' && <CompleteChoice issue={issue} onRegister={() => setDialog('register')} onDone={() => setDialog(null)} />}
      </Dialog>
      <Dialog
        open={dialog === 'register'}
        onOpenChange={(o) => !o && setDialog(null)}
        size="lg"
        title="Registrar no histórico"
        description={`"${issue.title}" vira um registro de serviço do imóvel, como qualquer outro: entra nos gastos e é selado.`}
      >
        {dialog === 'register' && (
          <ResolveForm issue={issue} onDone={() => setDialog(null)} onCancel={() => setDialog(active ? 'complete' : null)} />
        )}
      </Dialog>
      <Dialog
        open={dialog === 'cancel'}
        onOpenChange={(o) => !o && setDialog(null)}
        title="Cancelar solicitação"
        description="Use quando não vai mais ser feito. A solicitação continua guardada, com o motivo, e pode ser reaberta."
      >
        {dialog === 'cancel' && <CancelForm issue={issue} onDone={() => setDialog(null)} />}
      </Dialog>
      <RecordDialog recordId={openRecord} onClose={() => setOpenRecord(null)} />
    </>
  );
}

/** O que a seguradora vai perguntar: quando, por quê, o que foi atingido. E o sinistro, se já houver. */
function IncidentCard({ issue, canClaim, onClaim }: { issue: IssueDetail; canClaim: boolean; onClaim: () => void }) {
  return (
    <Card className="ring-orange-200">
      <CardHeader
        title="A ocorrência"
        description="O que a seguradora vai perguntar. As fotos dos danos ficam em Fotos e documentos."
      />
      <dl className="grid gap-x-6 gap-y-4 px-5 py-4 text-sm sm:grid-cols-2 sm:px-6">
        <Detail label="Quando aconteceu">{issue.occurredAt ? occurredText(issue.occurredAt) : 'Não informado'}</Detail>
        <Detail label="Causa">{issue.incidentCause ? INCIDENT_CAUSES[issue.incidentCause] : 'Ainda não se sabe'}</Detail>
        {issue.damages && (
          <div className="sm:col-span-2">
            <dt className="text-stone-500">Danos</dt>
            <dd className="mt-0.5 whitespace-pre-line text-stone-800">{issue.damages}</dd>
          </div>
        )}
      </dl>
      <div className="flex flex-wrap items-center gap-3 border-t border-stone-100 px-5 py-3.5 sm:px-6">
        {issue.claim ? (
          <>
            <ShieldCheck className="size-4 text-brand-700" aria-hidden />
            <span className="text-sm text-stone-700">Sinistro na {issue.claim.insurer}</span>
            <ClaimStatusBadge status={issue.claim.status} />
            <Link
              to="/app/imoveis/$propertyId"
              params={{ propertyId: issue.propertyId }}
              search={{ aba: 'seguros' }}
              className="ml-auto text-sm font-medium text-brand-700 hover:underline"
            >
              Acompanhar em Seguros
            </Link>
          </>
        ) : (
          <>
            <span className="text-sm text-stone-600">Tem seguro? Comunique a seguradora e registre o sinistro.</span>
            {canClaim && (
              <Button size="sm" variant="secondary" className="sm:ml-auto" onClick={onClaim}>
                <ShieldCheck className="size-4" aria-hidden /> Abrir sinistro
              </Button>
            )}
          </>
        )}
      </div>
    </Card>
  );
}

function ClaimFromIssue({ issue, onClose }: { issue: IssueDetail; onClose: () => void }) {
  const ins = useQuery(insuranceQuery(issue.propertyId));
  if (!ins.data) return null;
  if (ins.data.policies.length === 0) {
    return (
      <Dialog open onOpenChange={(o) => !o && onClose()} title="Nenhuma apólice cadastrada">
        <p className="text-sm text-stone-600">Cadastre o seguro do imóvel na aba Seguros e volte aqui para abrir o sinistro.</p>
        <div className="mt-5 flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>
            Fechar
          </Button>
          <Link
            to="/app/imoveis/$propertyId"
            params={{ propertyId: issue.propertyId }}
            search={{ aba: 'seguros' }}
            className={buttonClass()}
          >
            Ir para Seguros
          </Link>
        </div>
      </Dialog>
    );
  }
  return <OpenClaimDialog propertyId={issue.propertyId} policies={ins.data.policies} claims={ins.data.claims} issueId={issue.id} onClose={onClose} />;
}

function BackLink() {
  return (
    <Link
      to="/app/solicitacoes"
      className="mb-4 inline-flex items-center gap-1.5 text-sm font-semibold text-stone-600 hover:text-stone-900"
    >
      <ArrowLeft className="size-4" aria-hidden /> Solicitações
    </Link>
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

// ---------------------------------------------------------------------------
// Próximo passo
// ---------------------------------------------------------------------------

/**
 * O que fazer agora, em palavras simples, com o botão certo à mão. A pessoa não precisa
 * conhecer as situações: o cartão diz onde a solicitação está e oferece o passo seguinte.
 */
function NextStep({
  issue,
  canEdit,
  onDialog,
  onOpenRecord,
}: {
  issue: IssueDetail;
  canEdit: boolean;
  onDialog: (d: DialogKind) => void;
  onOpenRecord: (id: string) => void;
}) {
  const action = useIssueAction(issue.id);
  const toast = useToast();
  const active = isActiveIssue(issue.status);

  async function run(a: Parameters<typeof action.mutateAsync>[0], success: string) {
    try {
      await action.mutateAsync(a);
      toast.success(success);
    } catch (err) {
      toast.error(errorMessage(err));
    }
  }

  const status = (to: ActiveIssueStatus, label: string) => run({ type: 'status', status: to }, label);

  let buttons: ReactNode = null;
  if (canEdit) {
    switch (issue.status) {
      case 'open':
      case 'awaiting_quote':
        buttons = (
          <>
            <Button onClick={() => onDialog('quote')}>
              <Plus className="size-4" aria-hidden /> Adicionar orçamento
            </Button>
            {issue.status === 'open' && (
              <Button variant="secondary" loading={action.isPending} onClick={() => status('awaiting_quote', 'Anotado: esperando orçamento.')}>
                <Send className="size-4" aria-hidden /> Pedi orçamento
              </Button>
            )}
            <Button variant="secondary" loading={action.isPending} onClick={() => status('in_progress', 'Serviço em execução.')}>
              <Play className="size-4" aria-hidden /> O serviço começou
            </Button>
          </>
        );
        break;
      case 'awaiting_approval':
        buttons = (
          <Button variant="secondary" onClick={() => onDialog('quote')}>
            <Plus className="size-4" aria-hidden /> Adicionar outro orçamento
          </Button>
        );
        break;
      case 'approved':
        buttons = (
          <>
            <Button loading={action.isPending} onClick={() => status('in_progress', 'Serviço em execução.')}>
              <Play className="size-4" aria-hidden /> O serviço começou
            </Button>
            <Button variant="secondary" onClick={() => onDialog('complete')}>
              <CheckCircle2 className="size-4" aria-hidden /> Já terminou
            </Button>
          </>
        );
        break;
      case 'in_progress':
        buttons = (
          <Button onClick={() => onDialog('complete')}>
            <CheckCircle2 className="size-4" aria-hidden /> Concluir
          </Button>
        );
        break;
      case 'done':
        buttons = issue.record ? null : (
          <Button onClick={() => onDialog('register')}>
            <History className="size-4" aria-hidden /> Registrar no histórico
          </Button>
        );
        break;
      case 'canceled':
        buttons = (
          <Button variant="secondary" loading={action.isPending} onClick={() => run({ type: 'reopen' }, 'Solicitação reaberta.')}>
            <RotateCcw className="size-4" aria-hidden /> Reabrir
          </Button>
        );
        break;
    }
  }

  const message =
    issue.status === 'awaiting_approval'
      ? 'Chegou orçamento. Compare abaixo e aprove o que preferir.'
      : issue.status === 'done'
        ? issue.record
          ? null
          : 'O serviço terminou, mas ainda não está no histórico do imóvel. Registre para guardar o valor pago, a garantia e o comprovante.'
        : ISSUE_STATUS_HINTS[issue.status];

  return (
    <Card className={cn('px-5 py-4 sm:px-6', active && 'ring-brand-200')}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <p className="text-xs font-semibold tracking-wide text-stone-500 uppercase">{active ? 'Próximo passo' : 'Situação'}</p>
          {issue.status === 'done' && issue.record ? (
            <p className="mt-1 text-[15px] text-stone-800">
              Concluída e registrada no histórico em {formatIsoDate(issue.record.performedOn)}.{' '}
              <button type="button" className="font-semibold text-brand-700 hover:underline" onClick={() => onOpenRecord(issue.record!.id)}>
                Ver registro
              </button>
            </p>
          ) : (
            <p className="mt-1 text-[15px] text-stone-800">{message}</p>
          )}
          {issue.status === 'canceled' && <CancelReason issue={issue} />}
        </div>
      </div>
      {buttons && <div className="mt-4 flex flex-wrap gap-2">{buttons}</div>}
      {canEdit && active && (
        <div className="mt-4 flex flex-wrap items-end gap-x-4 gap-y-2 border-t border-stone-100 pt-4">
          <SelectField
            label="Situação"
            className="w-56"
            value={issue.status}
            disabled={action.isPending}
            onChange={(e) => status(e.target.value as ActiveIssueStatus, 'Situação atualizada.')}
          >
            {ACTIVE_ISSUE_STATUSES.map((s) => (
              <option key={s} value={s}>
                {ISSUE_STATUSES[s]}
              </option>
            ))}
          </SelectField>
          <div className="flex flex-wrap gap-2 pb-0.5">
            {issue.status !== 'in_progress' && (
              <Button variant="ghost" size="sm" onClick={() => onDialog('complete')}>
                <CheckCircle2 className="size-4" aria-hidden /> Concluir
              </Button>
            )}
            <Button variant="ghost" size="sm" className="text-red-700 hover:bg-red-50" onClick={() => onDialog('cancel')}>
              <Ban className="size-4" aria-hidden /> Cancelar solicitação
            </Button>
          </div>
        </div>
      )}
    </Card>
  );
}

function CancelReason({ issue }: { issue: IssueDetail }) {
  const event = issue.events.find((e) => e.action === 'canceled');
  const reason = event?.data?.reason;
  if (typeof reason !== 'string' || !reason) return null;
  return <p className="mt-1 text-sm text-stone-600">Motivo: {reason}</p>;
}

function CompleteChoice({ issue, onRegister, onDone }: { issue: IssueDetail; onRegister: () => void; onDone: () => void }) {
  const action = useIssueAction(issue.id);
  const toast = useToast();
  return (
    <div className="space-y-3">
      <Button block onClick={onRegister}>
        <History className="size-4" aria-hidden /> Concluir e registrar no histórico
      </Button>
      <Button
        block
        variant="secondary"
        loading={action.isPending}
        onClick={async () => {
          try {
            await action.mutateAsync({ type: 'complete' });
            toast.success('Solicitação concluída. Dá para registrar no histórico quando quiser.');
            onDone();
          } catch (err) {
            toast.error(errorMessage(err));
          }
        }}
      >
        Só concluir, sem registrar agora
      </Button>
      <p className="text-sm text-stone-500">
        Nada vai para o histórico nem para os gastos sem você confirmar o valor pago.
      </p>
    </div>
  );
}

const cancelForm = z.object({ reason: z.string().max(500, 'Motivo longo demais.').optional() });

function CancelForm({ issue, onDone }: { issue: IssueDetail; onDone: () => void }) {
  const action = useIssueAction(issue.id);
  const toast = useToast();
  const form = useForm({
    schema: cancelForm,
    initial: { reason: '' },
    onSubmit: async ({ reason }) => {
      await action.mutateAsync({ type: 'cancel', input: { reason: reason || null } });
      toast.success('Solicitação cancelada.');
      onDone();
    },
  });
  return (
    <form onSubmit={form.handleSubmit} noValidate className="space-y-5">
      {form.formError && <Alert tone="error">{form.formError}</Alert>}
      <TextareaField label="Motivo (opcional)" rows={2} placeholder="Ex.: o vizinho de cima resolveu por conta dele" {...form.field('reason')} />
      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <Button variant="secondary" onClick={onDone}>
          Voltar
        </Button>
        <Button type="submit" variant="danger" loading={form.submitting}>
          Cancelar solicitação
        </Button>
      </div>
    </form>
  );
}

// ---------------------------------------------------------------------------
// Orçamentos
// ---------------------------------------------------------------------------

function QuotesSection({ issue, canEdit, onAdd }: { issue: IssueDetail; canEdit: boolean; onAdd: () => void }) {
  const considered = issue.quoteList.filter((q) => q.status !== 'rejected');
  const lowest = considered.length > 1 ? Math.min(...considered.map((q) => q.amountCents)) : null;
  return (
    <Card>
      <CardHeader
        title="Orçamentos"
        description={
          issue.quoteList.length > 1 ? 'Do menor para o maior valor.' : 'Opcional. Com mais de um, você compara lado a lado.'
        }
        action={
          canEdit && issue.quoteList.length > 0 ? (
            <Button variant="secondary" size="sm" onClick={onAdd}>
              <Plus className="size-4" aria-hidden /> Adicionar
            </Button>
          ) : undefined
        }
      />
      {issue.quoteList.length === 0 ? (
        <div className="flex flex-col items-start gap-3 px-5 py-5 sm:px-6">
          <p className="text-sm text-stone-600">
            Nenhum orçamento anotado. Se for um conserto simples, dá para seguir sem: marque que o serviço começou e conclua no
            fim.
          </p>
          {canEdit && (
            <Button variant="secondary" size="sm" onClick={onAdd}>
              <Wallet className="size-4" aria-hidden /> Anotar orçamento
            </Button>
          )}
        </div>
      ) : (
        <ul className="grid gap-3 p-4 sm:grid-cols-2 sm:p-5" aria-label="Orçamentos">
          {issue.quoteList.map((q) => (
            <QuoteCard key={q.id} issue={issue} quote={q} lowest={q.status !== 'rejected' && q.amountCents === lowest} canEdit={canEdit} />
          ))}
        </ul>
      )}
    </Card>
  );
}

function QuoteCard({ issue, quote, lowest, canEdit }: { issue: IssueDetail; quote: IssueQuote; lowest: boolean; canEdit: boolean }) {
  const action = useIssueAction(issue.id);
  const toast = useToast();
  const who = quote.provider?.name ?? 'Prestador não informado';

  async function run(a: Parameters<typeof action.mutateAsync>[0], success: string) {
    try {
      await action.mutateAsync(a);
      toast.success(success);
    } catch (err) {
      toast.error(errorMessage(err));
    }
  }

  return (
    <li
      className={cn(
        'flex flex-col rounded-lg p-4 ring-1 ring-inset',
        quote.status === 'approved' ? 'bg-brand-50/60 ring-brand-300' : quote.status === 'rejected' ? 'bg-stone-50 ring-stone-200' : 'bg-white ring-stone-200',
      )}
    >
      <div className="flex items-start justify-between gap-2">
        <p className={cn('font-medium', quote.status === 'rejected' ? 'text-stone-500' : 'text-stone-900')}>{who}</p>
        <span
          className={cn(
            'shrink-0 rounded-full px-2 py-0.5 text-xs font-semibold ring-1 ring-inset',
            quote.status === 'approved'
              ? 'bg-brand-100 text-brand-800 ring-brand-200'
              : quote.status === 'rejected'
                ? 'bg-white text-stone-500 ring-stone-200'
                : 'bg-amber-50 text-amber-800 ring-amber-200',
          )}
        >
          {QUOTE_STATUSES[quote.status]}
        </span>
      </div>
      <p className={cn('mt-2 text-2xl font-bold tracking-tight', quote.status === 'rejected' ? 'text-stone-400 line-through' : 'text-stone-900')}>
        {formatMoney(quote.amountCents)}
      </p>
      {lowest && <p className="mt-0.5 text-xs font-semibold text-brand-700">Menor valor</p>}
      <dl className="mt-2 space-y-0.5 text-sm text-stone-600">
        <div>
          <dt className="inline">Prazo: </dt>
          <dd className="inline">
            {quote.estimatedDays === null ? 'não informado' : quote.estimatedDays === 1 ? '1 dia' : `${quote.estimatedDays} dias`}
          </dd>
        </div>
        <div>
          <dt className="inline">Recebido em </dt>
          <dd className="inline">{formatIsoDate(quote.quotedOn)}</dd>
        </div>
      </dl>
      {quote.description && <p className="mt-2 text-sm whitespace-pre-line text-stone-700">{quote.description}</p>}
      {canEdit && (
        <div className="mt-auto flex flex-wrap gap-2 pt-3">
          {quote.status !== 'approved' && (
            <Button size="sm" loading={action.isPending} onClick={() => run({ type: 'approveQuote', quoteId: quote.id }, 'Orçamento aprovado.')}>
              <ThumbsUp className="size-4" aria-hidden /> Aprovar
            </Button>
          )}
          {quote.status === 'pending' && (
            <Button
              size="sm"
              variant="secondary"
              loading={action.isPending}
              onClick={() => run({ type: 'rejectQuote', quoteId: quote.id }, 'Orçamento rejeitado.')}
            >
              <ThumbsDown className="size-4" aria-hidden /> Rejeitar
            </Button>
          )}
          {quote.status === 'approved' && (
            <Button
              size="sm"
              variant="secondary"
              loading={action.isPending}
              onClick={() => run({ type: 'rejectQuote', quoteId: quote.id }, 'Aprovação desfeita.')}
            >
              Desfazer aprovação
            </Button>
          )}
          {quote.status !== 'approved' && (
            <Button
              size="sm"
              variant="ghost"
              aria-label={`Remover orçamento de ${who}`}
              loading={action.isPending}
              onClick={() => {
                if (window.confirm(`Remover o orçamento de ${who}?`)) void run({ type: 'removeQuote', quoteId: quote.id }, 'Orçamento removido.');
              }}
            >
              <Trash2 className="size-4" aria-hidden />
            </Button>
          )}
        </div>
      )}
    </li>
  );
}

const quoteForm = z.object({
  providerId: z.string().optional(),
  amountCents: moneyText.refine((v) => v !== null && v !== undefined, 'Informe o valor do orçamento.'),
  estimatedDays: z
    .string()
    .optional()
    .refine((v) => !v || /^\d{1,4}$/.test(v.trim()), 'Informe o prazo em dias, só o número.'),
  quotedOn: isoDateSchema,
  description: z.string().max(2000, 'Descrição longa demais.').optional(),
});

function QuoteForm({ issue, onDone }: { issue: IssueDetail; onDone: () => void }) {
  const action = useIssueAction(issue.id);
  const toast = useToast();
  const today = todayIn();
  const form = useForm({
    schema: quoteForm,
    initial: { providerId: '', amountCents: '', estimatedDays: '', quotedOn: today, description: '' },
    onSubmit: async ({ providerId, amountCents, estimatedDays, ...data }) => {
      await action.mutateAsync({
        type: 'addQuote',
        input: {
          ...data,
          amountCents: amountCents!,
          providerId: providerId || null,
          estimatedDays: estimatedDays ? Number(estimatedDays) : null,
          description: data.description || null,
        },
      });
      toast.success('Orçamento anotado.');
      onDone();
    },
  });
  return (
    <form onSubmit={form.handleSubmit} noValidate className="space-y-5">
      {form.formError && <Alert tone="error">{form.formError}</Alert>}
      <ProviderSelect
        propertyId={issue.propertyId}
        label="Prestador"
        emptyLabel="Não informar"
        value={form.values.providerId ?? ''}
        onChange={(id) => form.setValue('providerId', id)}
        error={form.errors.providerId}
      />
      <div className="grid gap-5 sm:grid-cols-3">
        <Field label="Valor (R$)" inputMode="decimal" placeholder="0,00" {...form.field('amountCents')} />
        <Field label="Prazo (dias)" inputMode="numeric" placeholder="Ex.: 3" {...form.field('estimatedDays')} />
        <Field label="Recebido em" type="date" max={today} {...form.field('quotedOn')} />
      </div>
      <TextareaField
        label="O que inclui (opcional)"
        rows={3}
        placeholder="Material incluso? Pintura à parte? Garantia?"
        {...form.field('description')}
      />
      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <Button variant="secondary" onClick={onDone}>
          Cancelar
        </Button>
        <Button type="submit" loading={form.submitting}>
          Anotar orçamento
        </Button>
      </div>
    </form>
  );
}

// ---------------------------------------------------------------------------
// Linha do tempo
// ---------------------------------------------------------------------------

function money(v: unknown) {
  return typeof v === 'number' ? formatMoney(v) : '';
}

function statusLabel(v: unknown) {
  return typeof v === 'string' && v in ISSUE_STATUSES ? ISSUE_STATUSES[v as IssueStatus] : '';
}

/** O acontecimento em uma frase. */
function eventText(e: IssueEvent): { icon: typeof CircleDot; text: string; quote?: string } {
  const d = e.data ?? {};
  const from = typeof d.providerName === 'string' && d.providerName ? ` de ${d.providerName}` : '';
  switch (e.action) {
    case 'created':
      return { icon: CircleDot, text: 'Registro aberto' };
    case 'claim_opened':
      return { icon: ShieldCheck, text: `Sinistro aberto${typeof d.insurer === 'string' ? ` na ${d.insurer}` : ''}` };
    case 'updated':
      return {
        icon: Pencil,
        text: `Editou ${Array.isArray(d.fields) && d.fields.length ? (d.fields as string[]).join(', ') : 'a solicitação'}`,
      };
    case 'status_changed':
      return { icon: CircleDot, text: `Situação: ${statusLabel(d.from)} → ${statusLabel(d.to)}` };
    case 'note':
      return { icon: MessageSquare, text: 'Observação', quote: typeof d.text === 'string' ? d.text : '' };
    case 'quote_added':
      return { icon: Wallet, text: `Orçamento recebido${from}: ${money(d.amountCents)}` };
    case 'quote_approved':
      return {
        icon: ThumbsUp,
        text: `Orçamento aprovado${from}: ${money(d.amountCents)}${typeof d.othersRejected === 'number' && d.othersRejected > 0 ? ` (${d.othersRejected === 1 ? 'o outro foi rejeitado' : `os outros ${d.othersRejected} foram rejeitados`})` : ''}`,
      };
    case 'quote_rejected':
      return { icon: ThumbsDown, text: `Orçamento rejeitado${from}: ${money(d.amountCents)}` };
    case 'quote_removed':
      return { icon: Trash2, text: `Orçamento removido: ${money(d.amountCents)}` };
    case 'file_added':
      return { icon: FileText, text: `Arquivo adicionado: ${String(d.filename ?? '')}` };
    case 'file_removed':
      return { icon: FileText, text: `Arquivo removido: ${String(d.filename ?? '')}` };
    case 'completed':
      return { icon: CheckCircle2, text: 'Solicitação concluída' };
    case 'registered':
      return {
        icon: History,
        text: `Serviço registrado no histórico do imóvel${typeof d.costCents === 'number' ? ` · valor pago ${money(d.costCents)}` : ''}`,
      };
    case 'record_unlinked':
      return { icon: History, text: 'O registro no histórico foi excluído ou anulado. Dá para registrar de novo.' };
    case 'canceled':
      return { icon: Ban, text: 'Solicitação cancelada', quote: typeof d.reason === 'string' ? d.reason : undefined };
    case 'reopened':
      return { icon: RotateCcw, text: 'Solicitação reaberta' };
    default:
      return { icon: CircleDot, text: 'Atualização' };
  }
}

const noteForm = z.object({ text: z.string().trim().min(1, 'Escreva a observação.').max(2000, 'Observação longa demais.') });

function Timeline({ issue, canEdit }: { issue: IssueDetail; canEdit: boolean }) {
  const action = useIssueAction(issue.id);
  const toast = useToast();
  const form = useForm({
    schema: noteForm,
    initial: { text: '' },
    onSubmit: async ({ text }) => {
      await action.mutateAsync({ type: 'note', text });
      form.setValue('text', '');
      toast.success('Observação anotada.');
    },
  });
  return (
    <Card>
      <CardHeader title="Linha do tempo" description="Tudo o que aconteceu, do mais recente para o mais antigo." />
      {canEdit && (
        <form onSubmit={form.handleSubmit} noValidate className="space-y-2 border-b border-stone-100 px-5 py-4 sm:px-6">
          <TextareaField
            label="Adicionar observação"
            rows={2}
            placeholder="Ex.: o prestador vem na terça de manhã"
            {...form.field('text')}
          />
          <div className="flex justify-end">
            <Button type="submit" size="sm" variant="secondary" loading={form.submitting}>
              <MessageSquare className="size-4" aria-hidden /> Anotar
            </Button>
          </div>
        </form>
      )}
      <ol className="px-5 py-4 sm:px-6" aria-label="Linha do tempo">
        {issue.events.map((e, i) => {
          const { icon: Icon, text, quote } = eventText(e);
          return (
            <li key={e.id} className="relative flex gap-3 pb-5 last:pb-0">
              {i < issue.events.length - 1 && <span className="absolute top-8 bottom-0 left-[15px] w-px bg-stone-200" aria-hidden />}
              <span
                className={cn(
                  'grid size-8 shrink-0 place-items-center rounded-full ring-1 ring-inset',
                  e.action === 'note' ? 'bg-sky-50 text-sky-700 ring-sky-200' : 'bg-stone-50 text-stone-500 ring-stone-200',
                )}
              >
                <Icon className="size-4" aria-hidden />
              </span>
              <div className="min-w-0 flex-1 pt-1">
                <p className="text-sm font-medium text-stone-800">{text}</p>
                {quote && <p className="mt-1 rounded-lg bg-stone-50 px-3 py-2 text-sm whitespace-pre-line text-stone-700">{quote}</p>}
                <p className="mt-0.5 text-xs text-stone-500">
                  {e.userName && `${e.userName} · `}
                  {formatDateTime(e.at)}
                </p>
              </div>
            </li>
          );
        })}
      </ol>
    </Card>
  );
}
