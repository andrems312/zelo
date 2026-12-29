import { useState } from 'react';
import { Link } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import { AlertTriangle, Briefcase, Check, ClipboardCheck, Copy, KeyRound, MapPin, Pencil, RefreshCw, Share2 } from 'lucide-react';
import { formatConnectCode, PROFESSIONS, registryLabel, todayIn, type ClientProperty, type MyProfessionalProfile } from '@zelo/shared';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Alert, Card, PageHeader } from '@/components/ui/misc';
import { Spinner } from '@/components/ui/spinner';
import { useToast } from '@/components/ui/toast';
import { professionalDashboardQuery, useRenewConnectCode } from '@/features/professionals/queries';
import { ProfileDialog } from '@/features/professionals/ui';
import { EmptyState, formatIsoDate, relativeDue } from '@/features/properties/ui';
import { errorMessage } from '@/lib/api';
import { cn } from '@/lib/cn';

/**
 * Painel do profissional: os clientes (proprietários) e os imóveis de cada um, com o que pede
 * atenção primeiro. O perfil e o código de conexão ficam no topo.
 */
export function ProfessionalPage() {
  const dashboard = useQuery(professionalDashboardQuery);
  const [editing, setEditing] = useState(false);

  if (dashboard.isPending) {
    return (
      <div className="flex justify-center py-16 text-brand-700">
        <Spinner className="size-7" label="Carregando o painel" />
      </div>
    );
  }
  if (dashboard.isError) return <Alert tone="error">{errorMessage(dashboard.error)}</Alert>;
  const { profile, clients, totals } = dashboard.data;

  return (
    <>
      <PageHeader title="Clientes" description="Os imóveis em que você trabalha como profissional, com o que está atrasado em cada um." />
      {profile ? (
        <ProfileCard profile={profile} onEdit={() => setEditing(true)} />
      ) : (
        <Alert
          tone="info"
          title="Crie seu perfil profissional"
          className="mb-6"
          action={
            <Button size="sm" onClick={() => setEditing(true)}>
              Criar perfil
            </Button>
          }
        >
          Com o perfil, você ganha um código para passar aos clientes, e seu registro (CREA, CAU) assina os serviços e laudos.
        </Alert>
      )}
      {editing && <ProfileDialog profile={profile} onClose={() => setEditing(false)} />}

      {clients.length === 0 ? (
        <Card>
          <EmptyState icon={Briefcase} title="Nenhum imóvel de cliente ainda">
            {profile
              ? 'Passe o seu código ao proprietário: ele abre o imóvel, vai em Pessoas e digita o código. Ou peça que ele convide você pelo e-mail.'
              : 'Crie o perfil para ganhar o seu código, ou peça ao proprietário que convide você pelo e-mail como profissional.'}
          </EmptyState>
        </Card>
      ) : (
        <>
          <dl className="mb-6 grid grid-cols-2 gap-3 sm:grid-cols-4">
            <Stat label="Imóveis" value={totals.properties} />
            <Stat label="Manutenções atrasadas" value={totals.overdue} alert={totals.overdue > 0} />
            <Stat label="Solicitações abertas" value={totals.openIssues} />
            <Stat label="Vistorias em andamento" value={totals.draftInspections} />
          </dl>
          <div className="space-y-6">
            {clients.map((client) => (
              <section key={client.ownerName} aria-labelledby={`client-${client.ownerName}`}>
                <h2 id={`client-${client.ownerName}`} className="mb-2 text-sm font-semibold tracking-wide text-stone-500 uppercase">
                  {client.ownerName}
                </h2>
                <ul className="grid gap-3 sm:grid-cols-2">
                  {client.properties.map((p) => (
                    <li key={p.propertyId}>
                      <ClientPropertyCard property={p} />
                    </li>
                  ))}
                </ul>
              </section>
            ))}
          </div>
        </>
      )}
    </>
  );
}

function Stat({ label, value, alert }: { label: string; value: number; alert?: boolean }) {
  return (
    <div className="rounded-xl bg-white p-3.5 ring-1 ring-stone-200">
      <dt className="text-[13px] leading-snug text-stone-500">{label}</dt>
      <dd className={cn('mt-1 text-2xl font-bold tabular-nums', alert ? 'text-red-700' : 'text-stone-900')}>{value}</dd>
    </div>
  );
}

function ClientPropertyCard({ property: p }: { property: ClientProperty }) {
  const today = todayIn();
  const chips: { label: string; tone: 'red' | 'amber' | 'stone' }[] = [];
  if (p.overdue) chips.push({ label: p.overdue === 1 ? '1 atrasada' : `${p.overdue} atrasadas`, tone: 'red' });
  // Um chip só para as solicitações: o total, com as urgentes dentro (o número bate com o do painel).
  if (p.openIssues) {
    const total = p.openIssues === 1 ? '1 solicitação aberta' : `${p.openIssues} solicitações abertas`;
    const urgent = p.urgentIssues ? ` · ${p.urgentIssues === 1 ? '1 urgente' : `${p.urgentIssues} urgentes`}` : '';
    chips.push({ label: total + urgent, tone: p.urgentIssues ? 'red' : 'amber' });
  }
  if (p.draftInspections) chips.push({ label: p.draftInspections === 1 ? '1 vistoria aberta' : `${p.draftInspections} vistorias abertas`, tone: 'stone' });
  return (
    <Link
      to="/app/imoveis/$propertyId"
      params={{ propertyId: p.propertyId }}
      className="block rounded-xl bg-white p-4 ring-1 ring-stone-200 transition-colors hover:bg-stone-50 hover:ring-stone-300"
    >
      <p className="truncate font-semibold text-stone-900">{p.name}</p>
      {(p.city || p.state) && (
        <p className="mt-0.5 flex items-center gap-1 text-[13px] text-stone-500">
          <MapPin className="size-3.5" aria-hidden /> {[p.city, p.state].filter(Boolean).join('/')}
        </p>
      )}
      <div className="mt-2.5 flex flex-wrap gap-1.5">
        {chips.length ? (
          chips.map((c) => (
            <span
              key={c.label}
              className={cn(
                'inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium',
                c.tone === 'red' && 'bg-red-50 text-red-800',
                c.tone === 'amber' && 'bg-amber-50 text-amber-800',
                c.tone === 'stone' && 'bg-stone-100 text-stone-700',
              )}
            >
              {c.tone === 'red' && <AlertTriangle className="size-3" aria-hidden />}
              {c.label}
            </span>
          ))
        ) : (
          <span className="inline-flex items-center gap-1 rounded-full bg-brand-50 px-2 py-0.5 text-xs font-medium text-brand-800">
            <Check className="size-3" aria-hidden /> Em dia
          </span>
        )}
      </div>
      <p className="mt-2.5 text-[13px] text-stone-500">
        {p.nextDueDate ? <>Próxima manutenção: {relativeDue(p.nextDueDate, today).toLowerCase()}</> : 'Sem manutenção marcada'}
        {p.lastServiceOn && <> · último serviço em {formatIsoDate(p.lastServiceOn)}</>}
      </p>
    </Link>
  );
}

/** O perfil, com o código de conexão para passar aos clientes. */
function ProfileCard({ profile, onEdit }: { profile: MyProfessionalProfile; onEdit: () => void }) {
  const toast = useToast();
  const renew = useRenewConnectCode();
  const [copied, setCopied] = useState(false);
  const [confirmRenew, setConfirmRenew] = useState(false);
  const code = formatConnectCode(profile.connectCode);
  const registry = registryLabel(profile);
  const link = `${window.location.origin}/app/conectar?codigo=${profile.connectCode}`;
  const text = `Para me dar acesso ao seu imóvel no Zelo, use o código ${code} ou abra: ${link}`;

  return (
    <Card className="mb-6 p-4 sm:p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-sm font-semibold text-stone-900">{PROFESSIONS[profile.profession]}</p>
          <p className="text-[13px] text-stone-600">{[registry ?? 'Sem registro em conselho', profile.company].filter(Boolean).join(' · ')}</p>
        </div>
        <Button variant="ghost" size="sm" onClick={onEdit}>
          <Pencil className="size-4" aria-hidden /> Editar perfil
        </Button>
      </div>
      <div className="mt-4 rounded-lg bg-stone-50 p-3.5 ring-1 ring-stone-200 ring-inset">
        <p className="flex items-center gap-1.5 text-[13px] font-medium text-stone-600">
          <KeyRound className="size-3.5" aria-hidden /> Seu código de conexão
        </p>
        <div className="mt-1.5 flex flex-wrap items-center gap-2">
          <code className="font-mono text-xl font-bold tracking-widest text-stone-900">{code}</code>
          <div className="flex gap-1">
            <Button
              variant="secondary"
              size="sm"
              onClick={async () => {
                await navigator.clipboard.writeText(code);
                setCopied(true);
                setTimeout(() => setCopied(false), 1500);
              }}
            >
              {copied ? <Check className="size-4" aria-hidden /> : <Copy className="size-4" aria-hidden />} Copiar
            </Button>
            {'share' in navigator && (
              <Button variant="secondary" size="sm" onClick={() => void navigator.share({ text }).catch(() => undefined)}>
                <Share2 className="size-4" aria-hidden /> Enviar
              </Button>
            )}
          </div>
        </div>
        <p className="mt-2 text-[13px] leading-snug text-stone-600">
          O proprietário digita o código em Pessoas, no imóvel dele, e decide se dá acesso. Só ele pode dar; ninguém encontra você ou os
          imóveis pelo código.
        </p>
        <button type="button" onClick={() => setConfirmRenew(true)} className="mt-2 inline-flex items-center gap-1 text-[13px] font-medium text-brand-700 hover:underline">
          <RefreshCw className="size-3.5" aria-hidden /> Gerar outro código
        </button>
      </div>
      <Dialog
        open={confirmRenew}
        onOpenChange={setConfirmRenew}
        title="Gerar outro código?"
        description="O código atual para de funcionar. Quem já deu acesso a você continua com o acesso."
        footer={
          <>
            <Button variant="secondary" onClick={() => setConfirmRenew(false)}>
              Cancelar
            </Button>
            <Button
              loading={renew.isPending}
              onClick={async () => {
                try {
                  await renew.mutateAsync();
                  toast.success('Código novo gerado.');
                  setConfirmRenew(false);
                } catch (err) {
                  toast.error(errorMessage(err));
                }
              }}
            >
              Gerar outro
            </Button>
          </>
        }
      />
      <p className="mt-3 flex items-center gap-1.5 text-[13px] text-stone-500">
        <ClipboardCheck className="size-3.5" aria-hidden /> Nos imóveis dos clientes, use Vistorias → Inspeção técnica para fazer laudos com classificação de risco.
      </p>
    </Card>
  );
}
