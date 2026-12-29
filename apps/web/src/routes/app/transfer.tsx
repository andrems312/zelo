import { useState, type ReactNode } from 'react';
import { Link, useParams } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRightLeft,
  CheckCircle2,
  Circle,
  FileText,
  Info,
  KeyRound,
  Scale,
  Send,
} from 'lucide-react';
import {
  can,
  createTransferInput,
  formatDossierCode,
  ISSUE_STATUSES,
  ROLE_LABEL,
  TRANSFER_STATUS_LABEL,
  type TransferAttempt,
  type TransferHandover,
  type TransferPreparation,
  type TransferStatus,
} from '@zelo/shared';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Checkbox, Field } from '@/components/ui/field';
import { Alert, Card, CardHeader } from '@/components/ui/misc';
import { Spinner } from '@/components/ui/spinner';
import { useToast } from '@/components/ui/toast';
import { propertyQuery } from '@/features/properties/queries';
import { formatIsoDate } from '@/features/properties/ui';
import { transferQuery, useCreateDossier, useRevokeInvite, useStartTransfer } from '@/features/sharing/queries';
import { errorMessage } from '@/lib/api';
import { cn } from '@/lib/cn';
import { formatDate, formatRelative } from '@/lib/format';
import { usePageTitle } from '@/lib/page-title';

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

const STEPS = ['Preparar', 'Entregar', 'Revisar e enviar', 'Aguardar aceite'] as const;

/** Etapas no alto da página, como as de um pedido acompanhado. */
function Stepper({ current }: { current: number }) {
  return (
    <ol className="mb-6 grid grid-cols-2 gap-2 sm:grid-cols-4" aria-label="Etapas da transferência">
      {STEPS.map((label, i) => {
        const done = i < current;
        const active = i === current;
        return (
          <li
            key={label}
            aria-current={active ? 'step' : undefined}
            className={cn(
              'flex items-center gap-2 rounded-lg px-3 py-2 text-sm ring-1 ring-inset',
              active
                ? 'bg-brand-50 font-semibold text-brand-800 ring-brand-200'
                : done
                  ? 'bg-white text-stone-700 ring-stone-200'
                  : 'bg-white text-stone-400 ring-stone-200',
            )}
          >
            <span
              className={cn(
                'grid size-6 shrink-0 place-items-center rounded-full text-xs font-bold',
                done ? 'bg-brand-600 text-white' : active ? 'bg-brand-700 text-white' : 'bg-stone-100 text-stone-500',
              )}
            >
              {done ? <CheckCircle2 className="size-4" aria-hidden /> : i + 1}
            </span>
            {label}
          </li>
        );
      })}
    </ol>
  );
}

type CheckStatus = 'ok' | 'attention' | 'info';

interface CheckItem {
  key: string;
  status: CheckStatus;
  title: string;
  detail: ReactNode;
  tab?: 'documentos' | 'historico' | 'equipamentos' | 'solicitacoes' | 'plano' | 'sobre' | 'locacao';
  action?: ReactNode;
}

const STATUS_ICON: Record<CheckStatus, { icon: typeof CheckCircle2; className: string; label: string }> = {
  ok: { icon: CheckCircle2, className: 'text-brand-700', label: 'Em ordem' },
  attention: { icon: AlertTriangle, className: 'text-amber-600', label: 'Merece atenção' },
  info: { icon: Info, className: 'text-sky-700', label: 'Para saber' },
};

function checklist(p: TransferPreparation, dossierAction: ReactNode): CheckItem[] {
  const d = p.documents;
  const items: CheckItem[] = [
    {
      key: 'essentials',
      status: d.missingEssentials.length ? 'attention' : 'ok',
      title: 'Documentos essenciais',
      detail: d.missingEssentials.length
        ? `Ainda não guardados: ${d.missingEssentials.join(', ')}.`
        : 'Os documentos básicos deste tipo de imóvel estão guardados.',
      tab: 'documentos',
    },
    {
      key: 'validity',
      status: d.expired.length ? 'attention' : d.expiring.length ? 'info' : 'ok',
      title: 'Validade dos documentos',
      detail: d.expired.length
        ? `Vencidos: ${d.expired.map((x) => `${x.title} (${formatIsoDate(x.expiresOn)})`).join(', ')}. Renove ou avise quem vai receber.`
        : d.expiring.length
          ? `Vencem em breve: ${d.expiring.map((x) => `${x.title} (${formatIsoDate(x.expiresOn)})`).join(', ')}.`
          : 'Nenhum documento vencido ou perto de vencer.',
      tab: 'documentos',
    },
    {
      key: 'files',
      status: d.withoutFile ? 'attention' : 'ok',
      title: 'Arquivos dos documentos',
      detail: d.total
        ? d.withoutFile
          ? `${plural(d.withoutFile, 'documento está', 'documentos estão')} sem o arquivo anexado.`
          : `${plural(d.total, 'documento guardado', 'documentos guardados')}, todos com arquivo.`
        : 'Nenhum documento guardado ainda.',
      tab: 'documentos',
    },
    {
      key: 'records',
      status: p.records.sealed + p.records.unsealed === 0 ? 'attention' : p.records.unsealed ? 'info' : 'ok',
      title: 'Histórico de serviços',
      detail:
        p.records.sealed + p.records.unsealed === 0
          ? 'Nenhum serviço registrado. Registre os principais antes de entregar.'
          : `${plural(p.records.sealed, 'serviço selado', 'serviços selados')}${
              p.records.first ? `, de ${formatIsoDate(p.records.first)} a ${formatIsoDate(p.records.last!)}` : ''
            }.${
              p.records.unsealed
                ? ` ${plural(p.records.unsealed, 'registro recente ainda não foi selado', 'registros recentes ainda não foram selados')}: ${p.records.unsealed === 1 ? 'ele será selado' : 'eles serão selados'} no aceite e não poderão mais ser alterados. Revise antes de enviar.`
                : ''
            }`,
      tab: 'historico',
    },
    {
      key: 'equipment',
      status: p.equipment.active && p.equipment.withFiles < p.equipment.active ? 'info' : 'ok',
      title: 'Equipamentos e garantias',
      detail: p.equipment.active
        ? `${plural(p.equipment.active, 'equipamento em uso', 'equipamentos em uso')} (${p.equipment.withFiles} com nota ou manual) · ${plural(
            p.warranties.active,
            'garantia vigente',
            'garantias vigentes',
          )}${p.warranties.expiringSoon ? `, ${p.warranties.expiringSoon} acabando nos próximos 90 dias` : ''}.${pendingSealText(p)}`
        : `Nenhum equipamento cadastrado · ${plural(p.warranties.active, 'garantia vigente', 'garantias vigentes')}.${pendingSealText(p)}`,
      tab: 'equipamentos',
    },
    {
      key: 'requests',
      status: p.openRequests.length ? 'info' : 'ok',
      title: 'Solicitações em andamento',
      detail: p.openRequests.length ? (
        <>
          Vão junto para o novo proprietário. Conclua ou cancele as que não fazem mais sentido.
          <ul className="mt-1.5 space-y-0.5">
            {p.openRequests.map((r) => (
              <li key={r.id}>
                <Link to="/app/solicitacoes/$issueId" params={{ issueId: r.id }} className="font-medium text-stone-800 hover:underline">
                  {r.title}
                </Link>{' '}
                · {ISSUE_STATUSES[r.status]}
                {r.scheduledOn && ` · marcada para ${formatIsoDate(r.scheduledOn)}`}
              </li>
            ))}
          </ul>
        </>
      ) : (
        'Nenhuma solicitação aberta.'
      ),
      tab: 'solicitacoes',
    },
    ...(p.lease
      ? [
          {
            key: 'lease',
            status: 'info' as const,
            title: 'Imóvel alugado',
            detail: `A locação de ${p.lease.tenantName}${p.lease.endsOn ? ` (prazo até ${formatIsoDate(p.lease.endsOn)})` : ''} passa para o novo proprietário com as vistorias${
              p.lease.tenantHasAccess ? ', e o inquilino continua com acesso' : ''
            }. Se quem compra é o próprio inquilino, a locação se encerra na compra. Os aluguéis já recebidos não aparecem para o comprador: exporte o financeiro antes, se quiser guardar.`,
            tab: 'locacao' as const,
          },
        ]
      : []),
    {
      key: 'plan',
      status: p.plan.overdue ? 'attention' : 'ok',
      title: 'Compromissos do plano',
      detail: (
        <>
          {p.plan.overdue
            ? `${plural(p.plan.overdue, 'manutenção atrasada', 'manutenções atrasadas')}. Faça ou registre antes de entregar, se possível.`
            : `${plural(p.plan.active, 'manutenção no plano', 'manutenções no plano')}, nenhuma atrasada.`}
          {p.plan.upcoming.length > 0 && (
            <span className="mt-1 block">
              Próximas: {p.plan.upcoming.map((t) => `${t.title} (${formatIsoDate(t.nextDueDate)})`).join(' · ')}
            </span>
          )}
        </>
      ),
      tab: 'plano',
    },
    {
      key: 'dossier',
      status: p.latestDossier?.upToDate ? 'ok' : 'attention',
      title: 'Dossiê de entrega',
      detail: p.latestDossier
        ? `Último dossiê ${formatDossierCode(p.latestDossier.code)}, emitido ${formatRelative(p.latestDossier.createdAt)}${
            p.latestDossier.upToDate ? ', com todos os serviços selados.' : '. Há serviços selados depois dele: gere um atualizado.'
          }`
        : 'Nenhum dossiê ativo. Gere um para entregar junto: é o resumo em PDF que o novo proprietário pode guardar e conferir.',
      action: dossierAction,
    },
    {
      key: 'people',
      status: p.members.length ? 'info' : 'ok',
      title: 'Pessoas com acesso',
      detail: p.members.length
        ? `Perdem o acesso quando a transferência for aceita: ${p.members.map((m) => `${m.name} (${ROLE_LABEL[m.role].toLowerCase()})`).join(', ')}. O novo proprietário pode convidá-las de novo.`
        : 'Só você tem acesso a este imóvel.',
    },
  ];
  return items;
}

function ChecklistStep({
  propertyId,
  preparation,
  onNext,
}: {
  propertyId: string;
  preparation: TransferPreparation;
  onNext: () => void;
}) {
  const toast = useToast();
  const create = useCreateDossier(propertyId);
  const dossierAction = !preparation.latestDossier?.upToDate && (
    <Button
      size="sm"
      variant="secondary"
      loading={create.isPending}
      onClick={async () => {
        try {
          const d = await create.mutateAsync({ includePhotos: true, includeOpenRequests: true });
          toast.success(`Dossiê ${formatDossierCode(d.code)} gerado.`);
        } catch (err) {
          toast.error(errorMessage(err));
        }
      }}
    >
      <FileText className="size-4" aria-hidden /> Gerar dossiê atualizado
    </Button>
  );
  const items = checklist(preparation, dossierAction);
  const ok = items.filter((i) => i.status === 'ok').length;

  return (
    <Card>
      <CardHeader
        title="Checklist de entrega"
        description="Um retrato do que vai junto com o imóvel. Os itens são recomendações: nada aqui impede a transferência."
      />
      <div className="px-5 pt-4 sm:px-6">
        <div className="flex items-center justify-between text-sm">
          <span className="font-medium text-stone-700">
            {ok} de {items.length} itens em ordem
          </span>
        </div>
        <div className="mt-2 h-2 overflow-hidden rounded-full bg-stone-100" aria-hidden>
          <div className="h-full rounded-full bg-brand-600" style={{ width: `${Math.round((ok / items.length) * 100)}%` }} />
        </div>
      </div>
      <ul className="mt-2 divide-y divide-stone-100">
        {items.map((item) => {
          const { icon: Icon, className, label } = STATUS_ICON[item.status];
          return (
            <li key={item.key} className="flex gap-3 px-5 py-4 sm:px-6">
              <Icon className={cn('mt-0.5 size-5 shrink-0', className)} aria-label={label} />
              <div className="min-w-0 flex-1">
                <p className="font-medium text-stone-900">{item.title}</p>
                <div className="mt-0.5 text-sm text-stone-600">{item.detail}</div>
                {(item.action || item.tab) && (
                  <div className="mt-2 flex flex-wrap gap-2">
                    {item.action}
                    {item.tab && (
                      <Link
                        to="/app/imoveis/$propertyId"
                        params={{ propertyId }}
                        search={{ aba: item.tab }}
                        className="text-sm font-semibold text-brand-700 hover:underline"
                      >
                        Abrir
                      </Link>
                    )}
                  </div>
                )}
              </div>
            </li>
          );
        })}
      </ul>
      <div className="flex justify-end border-t border-stone-100 px-5 py-4 sm:px-6">
        <Button onClick={onNext}>Continuar para a entrega</Button>
      </div>
    </Card>
  );
}

interface Delivery {
  email: string;
  keepAccess: boolean;
  dossierId: string | null;
}

function DeliveryStep({
  preparation,
  value,
  onBack,
  onNext,
}: {
  preparation: TransferPreparation;
  value: Delivery;
  onBack: () => void;
  onNext: (v: Delivery) => void;
}) {
  const [email, setEmail] = useState(value.email);
  const [keepAccess, setKeepAccess] = useState(value.keepAccess);
  const [attach, setAttach] = useState(value.dossierId !== null || value.email === '');
  const [error, setError] = useState<string | null>(null);
  const dossier = preparation.latestDossier;

  return (
    <Card>
      <CardHeader
        title="Para quem vai o imóvel"
        description="O novo proprietário recebe um e-mail e precisa aceitar com uma conta no Zelo usando esse endereço."
      />
      <form
        className="space-y-5 px-5 py-5 sm:px-6"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          const parsed = createTransferInput.safeParse({ email, keepAccess });
          if (!parsed.success) {
            setError(parsed.error.issues[0]?.message ?? 'Confira o e-mail.');
            return;
          }
          onNext({ email: parsed.data.email, keepAccess, dossierId: attach && dossier ? dossier.id : null });
        }}
      >
        <Field
          label="E-mail do novo proprietário"
          type="email"
          inputMode="email"
          autoComplete="off"
          value={email}
          error={error ?? undefined}
          onChange={(e) => {
            setEmail(e.target.value);
            setError(null);
          }}
        />
        <Checkbox
          label={
            <>
              <span className="block">Continuar vendo o histórico de serviços até a transferência (só consulta)</span>
              <span className="block text-[13px] text-stone-500">
                Você vê só os serviços registrados até o aceite e as datas de passagem de dono. Plano, documentos,
                gastos, avisos e o que o novo proprietário registrar não aparecem para você. Ele pode remover esse
                acesso quando quiser.
              </span>
            </>
          }
          checked={keepAccess}
          onChange={(e) => setKeepAccess(e.target.checked)}
        />
        {dossier ? (
          <Checkbox
            label={
              <>
                <span className="block">Anexar o dossiê {formatDossierCode(dossier.code)}</span>
                <span className="block text-[13px] text-stone-500">
                  Emitido {formatRelative(dossier.createdAt)}
                  {dossier.upToDate ? '' : ' · há serviços selados depois dele'}. O código aparece para quem recebe o
                  pedido.
                </span>
              </>
            }
            checked={attach}
            onChange={(e) => setAttach(e.target.checked)}
          />
        ) : (
          <p className="text-sm text-stone-500">
            Nenhum dossiê ativo para anexar. Você pode voltar à checklist e gerar um.
          </p>
        )}
        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-between">
          <Button variant="secondary" onClick={onBack}>
            Voltar
          </Button>
          <Button type="submit">Revisar a entrega</Button>
        </div>
      </form>
    </Card>
  );
}

function ReviewStep({
  propertyId,
  preparation: p,
  delivery,
  onBack,
}: {
  propertyId: string;
  preparation: TransferPreparation;
  delivery: Delivery;
  onBack: () => void;
}) {
  const toast = useToast();
  const start = useStartTransfer(propertyId);
  const [confirmed, setConfirmed] = useState(false);
  const dossier = delivery.dossierId && p.latestDossier?.id === delivery.dossierId ? p.latestDossier : null;

  return (
    <Card>
      <CardHeader title="Revise antes de enviar" description={`O pedido vai para ${delivery.email} e vale por 7 dias.`} />
      <div className="grid gap-6 px-5 py-5 sm:px-6 lg:grid-cols-2">
        <section>
          <h3 className="text-sm font-semibold text-stone-900">O que vai junto</h3>
          <ul className="mt-2 space-y-1.5 text-sm text-stone-700">
            <li>
              {plural(p.records.sealed, 'serviço selado', 'serviços selados')}
              {p.records.unsealed
                ? ` e ${plural(p.records.unsealed, 'registro recente, selado', 'registros recentes, selados')} no aceite`
                : ''}
              , com fotos e comprovantes
            </li>
            <li>{plural(p.documents.total, 'documento', 'documentos')} e seus arquivos</li>
            <li>
              {plural(p.equipment.active, 'equipamento em uso', 'equipamentos em uso')} e{' '}
              {plural(p.warranties.active, 'garantia vigente', 'garantias vigentes')}
            </li>
            <li>{plural(p.openRequests.length, 'solicitação em andamento', 'solicitações em andamento')}</li>
            <li>o plano de manutenção ({plural(p.plan.active, 'manutenção', 'manutenções')}), prestadores e gastos registrados</li>
            <li>
              {dossier ? `o dossiê ${formatDossierCode(dossier.code)} anexado` : 'sem dossiê anexado'} e os dossiês já
              emitidos, que continuam válidos
            </li>
          </ul>
        </section>
        <section>
          <h3 className="text-sm font-semibold text-stone-900">O que acontece com os acessos</h3>
          <ul className="mt-2 space-y-1.5 text-sm text-stone-700">
            <li>{delivery.email} vira o proprietário, com controle total;</li>
            <li>
              {delivery.keepAccess
                ? 'você continua vendo só o histórico de serviços até a transferência, para consulta;'
                : 'você deixa de ver o imóvel no Zelo;'}
            </li>
            <li>
              {p.members.length
                ? `${p.members.map((m) => m.name).join(', ')} ${p.members.length === 1 ? 'perde' : 'perdem'} o acesso;`
                : 'não há outras pessoas com acesso;'}
            </li>
            <li>convites pendentes deste imóvel são cancelados.</li>
          </ul>
          <h3 className="mt-4 text-sm font-semibold text-stone-900">O que não muda</h3>
          <p className="mt-2 text-sm text-stone-700">
            Os serviços são selados no aceite e não podem mais ser alterados nem excluídos; um serviço só pode ser
            anulado com um motivo, que fica visível. Documentos e arquivos com mais de 48 horas não podem ser apagados.
            Os dossiês já emitidos continuam válidos, mas quem tem o link deles não vê o que o novo proprietário fizer
            depois. A data da transferência entra no histórico de proprietários, sem nomes.
          </p>
        </section>
      </div>
      <div className="space-y-4 border-t border-stone-100 px-5 py-5 sm:px-6">
        <Alert tone="info" title="Isto não substitui a escritura">
          A transferência no Zelo entrega o histórico digital do imóvel. A venda ou doação continua dependendo da
          escritura, do registro em cartório e dos demais procedimentos legais.
        </Alert>
        {start.isError && <Alert tone="error">{errorMessage(start.error)}</Alert>}
        <Checkbox
          label="Revisei o que será entregue e quero enviar o pedido de transferência."
          checked={confirmed}
          onChange={(e) => setConfirmed(e.target.checked)}
        />
        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-between">
          <Button variant="secondary" onClick={onBack}>
            Voltar
          </Button>
          <Button
            disabled={!confirmed}
            loading={start.isPending}
            onClick={async () => {
              try {
                await start.mutateAsync(delivery);
                toast.success(`Pedido de transferência enviado para ${delivery.email}.`);
              } catch {
                /* a mensagem aparece acima */
              }
            }}
          >
            <Send className="size-4" aria-hidden /> Enviar pedido de transferência
          </Button>
        </div>
      </div>
    </Card>
  );
}

const STATUS_STYLE: Record<TransferStatus, string> = {
  pending: 'bg-amber-50 text-amber-900 ring-amber-200',
  accepted: 'bg-brand-50 text-brand-800 ring-brand-200',
  declined: 'bg-red-50 text-red-800 ring-red-200',
  canceled: 'bg-stone-50 text-stone-600 ring-stone-200',
  expired: 'bg-stone-50 text-stone-600 ring-stone-200',
};

function StatusBadge({ status }: { status: TransferStatus }) {
  return (
    <span className={cn('inline-flex shrink-0 rounded-full px-2 py-0.5 text-xs font-semibold ring-1 ring-inset', STATUS_STYLE[status])}>
      {TRANSFER_STATUS_LABEL[status]}
    </span>
  );
}

function PendingStep({ propertyId, attempt }: { propertyId: string; attempt: TransferAttempt }) {
  const toast = useToast();
  const start = useStartTransfer(propertyId);
  const revoke = useRevokeInvite();
  const [confirmCancel, setConfirmCancel] = useState(false);
  return (
    <Card>
      <CardHeader
        title="Aguardando o aceite"
        description="Nada muda no imóvel até a pessoa aceitar. Você pode reenviar o e-mail ou cancelar a qualquer momento."
      />
      <ol className="space-y-4 px-5 py-5 sm:px-6">
        <TimelineItem done title="Pedido enviado" detail={`Para ${attempt.email}, ${formatDate(attempt.createdAt)}.`} />
        <TimelineItem
          current
          title="Aceite do novo proprietário"
          detail={`Ele precisa entrar com essa conta, revisar a entrega e confirmar. O link expira ${formatRelative(attempt.expiresAt)}.`}
        />
        <TimelineItem
          title="Imóvel transferido"
          detail={attempt.keepAccess ? 'Você passa a ver só o histórico de serviços até hoje.' : 'Você deixa de ver o imóvel.'}
        />
      </ol>
      {attempt.dossier && (
        <p className="px-5 pb-4 text-sm text-stone-600 sm:px-6">Dossiê anexado: {formatDossierCode(attempt.dossier.code)}.</p>
      )}
      <div className="flex flex-col-reverse gap-2 border-t border-stone-100 px-5 py-4 sm:flex-row sm:justify-end sm:px-6">
        <Button variant="danger-outline" onClick={() => setConfirmCancel(true)}>
          Cancelar transferência
        </Button>
        <Button
          variant="secondary"
          loading={start.isPending}
          onClick={async () => {
            try {
              await start.mutateAsync({ email: attempt.email ?? '', keepAccess: attempt.keepAccess, dossierId: attempt.dossier?.id ?? null });
              toast.success('Pedido reenviado. O link anterior deixou de valer.');
            } catch (err) {
              toast.error(errorMessage(err));
            }
          }}
        >
          <Send className="size-4" aria-hidden /> Reenviar e-mail
        </Button>
      </div>
      <Dialog
        open={confirmCancel}
        onOpenChange={setConfirmCancel}
        title="Cancelar a transferência?"
        description={`O link enviado para ${attempt.email} deixa de funcionar. Você continua como proprietário.`}
        footer={
          <>
            <Button variant="secondary" onClick={() => setConfirmCancel(false)}>
              Voltar
            </Button>
            <Button
              variant="danger"
              loading={revoke.isPending}
              onClick={async () => {
                try {
                  await revoke.mutateAsync(attempt.id);
                  toast.success('Transferência cancelada.');
                  setConfirmCancel(false);
                } catch (err) {
                  toast.error(errorMessage(err));
                }
              }}
            >
              Cancelar transferência
            </Button>
          </>
        }
      />
    </Card>
  );
}

function TimelineItem({ title, detail, done, current }: { title: string; detail: string; done?: boolean; current?: boolean }) {
  const Icon = done ? CheckCircle2 : Circle;
  return (
    <li className="flex gap-3">
      <Icon
        className={cn('mt-0.5 size-5 shrink-0', done ? 'text-brand-700' : current ? 'text-amber-600' : 'text-stone-300')}
        aria-hidden
      />
      <div>
        <p className={cn('font-medium', done || current ? 'text-stone-900' : 'text-stone-500')}>{title}</p>
        <p className="text-sm text-stone-600">{detail}</p>
      </div>
    </li>
  );
}

function HandoverSummary({ h }: { h: TransferHandover }) {
  return (
    <p className="text-sm text-stone-600">
      {[
        plural(h.sealedRecords, 'serviço selado', 'serviços selados'),
        plural(h.documents, 'documento', 'documentos'),
        plural(h.equipment, 'equipamento', 'equipamentos'),
        plural(h.openRequests, 'solicitação em andamento', 'solicitações em andamento'),
        h.dossierCode && `dossiê ${formatDossierCode(h.dossierCode)}`,
      ]
        .filter(Boolean)
        .join(' · ')}
    </p>
  );
}

function AttemptsCard({ attempts }: { attempts: TransferAttempt[] }) {
  if (!attempts.length) return null;
  return (
    <Card>
      <CardHeader title="Pedidos anteriores" description="Expirados, recusados e cancelados não mudaram nada no imóvel." />
      <ul className="divide-y divide-stone-100">
        {attempts.map((a) => (
          <li key={a.id} className="flex items-start gap-3 px-5 py-3 sm:px-6">
            <span className="min-w-0 flex-1">
              <span className="block truncate font-medium text-stone-900">{a.email ?? 'Conta excluída'}</span>
              <span className="block text-[13px] text-stone-500">
                Enviado em {formatDate(a.createdAt)}
                {a.closedAt && a.status !== 'expired' && ` · ${TRANSFER_STATUS_LABEL[a.status].toLowerCase()} em ${formatDate(a.closedAt)}`}
                {a.status === 'expired' && ` · expirou em ${formatDate(a.expiresAt)}`}
              </span>
            </span>
            <StatusBadge status={a.status} />
          </li>
        ))}
      </ul>
    </Card>
  );
}

/** Preparação, revisão e acompanhamento da transferência do imóvel. */
export function TransferPage() {
  const { propertyId } = useParams({ from: '/app/imoveis/$propertyId/transferencia' });
  const property = useQuery(propertyQuery(propertyId));
  const canTransfer = !!property.data && can(property.data.role, 'transfer.manage');
  const overview = useQuery({ ...transferQuery(propertyId), enabled: canTransfer });
  const [step, setStep] = useState(0);
  const [delivery, setDelivery] = useState<Delivery>({ email: '', keepAccess: false, dossierId: null });
  usePageTitle(property.data ? `Transferir ${property.data.name}` : undefined);

  const back = (
    <Link
      to="/app/imoveis/$propertyId"
      params={{ propertyId }}
      search={{ aba: 'sobre' }}
      className="mb-4 inline-flex items-center gap-1.5 text-sm font-medium text-stone-600 hover:text-brand-700"
    >
      <ArrowLeft className="size-4" aria-hidden /> {property.data?.name ?? 'Voltar ao imóvel'}
    </Link>
  );

  if (property.isPending || (canTransfer && overview.isPending)) {
    return (
      <div className="flex justify-center py-16 text-brand-700">
        <Spinner className="size-6" label="Carregando transferência" />
      </div>
    );
  }
  if (property.isError || overview.isError) {
    return (
      <>
        {back}
        <Alert tone="error">{errorMessage(property.error ?? overview.error)}</Alert>
      </>
    );
  }
  if (!canTransfer || !overview.data) {
    return (
      <>
        {back}
        <Alert tone="info" title="Só o proprietário transfere o imóvel">
          Você tem acesso como {ROLE_LABEL[property.data.role].toLowerCase()}. Fale com o proprietário se o imóvel vai
          mudar de mãos.
        </Alert>
      </>
    );
  }

  const { preparation, attempts, received } = overview.data;
  const pending = attempts.find((a) => a.status === 'pending');
  const past = attempts.filter((a) => a.status !== 'pending');
  const current = pending ? 3 : step;

  return (
    <>
      {back}
      <header className="mb-6 flex items-start gap-4">
        <span className="grid size-12 shrink-0 place-items-center rounded-xl bg-brand-50 text-brand-700">
          <ArrowRightLeft className="size-6" aria-hidden />
        </span>
        <div className="min-w-0">
          <h1 className="text-2xl font-bold tracking-tight text-stone-900 sm:text-[28px]">Transferir o imóvel</h1>
          <p className="mt-1 text-sm text-stone-600">
            Entregue ao novo proprietário o acesso e a memória do imóvel: histórico, documentos, garantias e o que ainda
            está em andamento.
          </p>
        </div>
      </header>

      <Stepper current={current} />

      <div className="space-y-6">
        {pending ? (
          <PendingStep propertyId={propertyId} attempt={pending} />
        ) : step === 0 ? (
          <ChecklistStep propertyId={propertyId} preparation={preparation} onNext={() => setStep(1)} />
        ) : step === 1 ? (
          <DeliveryStep
            preparation={preparation}
            value={delivery}
            onBack={() => setStep(0)}
            onNext={(v) => {
              setDelivery(v);
              setStep(2);
            }}
          />
        ) : (
          <ReviewStep propertyId={propertyId} preparation={preparation} delivery={delivery} onBack={() => setStep(1)} />
        )}

        <AttemptsCard attempts={past} />

        {received && (
          <Card>
            <CardHeader
              title="Como você recebeu este imóvel"
              description={`Transferência aceita em ${formatDate(received.at)}${
                received.handover?.fromName ? `, enviada por ${received.handover.fromName}` : ''
              }.`}
            />
            {received.handover && (
              <div className="flex gap-3 px-5 py-4 sm:px-6">
                <KeyRound className="mt-0.5 size-5 shrink-0 text-brand-700" aria-hidden />
                <HandoverSummary h={received.handover} />
              </div>
            )}
          </Card>
        )}

        <p className="flex items-start gap-2 text-[13px] text-stone-500">
          <Scale className="mt-0.5 size-4 shrink-0" aria-hidden />
          A transferência no Zelo cuida do histórico digital. Ela não substitui escritura, registro em cartório ou outros
          procedimentos legais da venda.
        </p>
      </div>
    </>
  );
}


/**
 * Garantias de serviços ainda sem selo: contam aqui, mas um dossiê emitido agora só traz as dos
 * selados. Na entrega, o aceite sela tudo e os dois números se encontram.
 */
function pendingSealText(p: TransferPreparation) {
  const n = p.warranties.pendingSeal;
  if (!n) return '';
  return n === 1
    ? ' Uma delas é de um serviço ainda sem selo: entra no dossiê depois de selado, o que acontece no máximo na entrega.'
    : ` ${n} delas são de serviços ainda sem selo: entram no dossiê depois de selados, o que acontece no máximo na entrega.`;
}
