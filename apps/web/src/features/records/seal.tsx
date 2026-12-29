import { useState } from 'react';
import { Check, Copy, Hourglass, Lock } from 'lucide-react';
import { SEAL_AFTER_HOURS, type ServiceRecord } from '@zelo/shared';
import { Button } from '@/components/ui/button';
import { useToast } from '@/components/ui/toast';
import { errorMessage } from '@/lib/api';
import { cn } from '@/lib/cn';
import { useSealRecord } from './queries';

const dateTime = new Intl.DateTimeFormat('pt-BR', { dateStyle: 'medium', timeStyle: 'short' });

export function formatDateTime(iso: string) {
  return dateTime.format(new Date(iso));
}

export function shortHash(hash: string) {
  return `${hash.slice(0, 8)}…${hash.slice(-8)}`;
}

/** Situação do registro. `compact`: só o ícone no celular (o texto fica para leitores de tela). */
export function SealBadge({ record, className, compact }: { record: ServiceRecord; className?: string; compact?: boolean }) {
  const label = (text: string) => <span className={compact ? 'sr-only sm:not-sr-only' : undefined}>{text}</span>;
  if (record.voided) {
    return <span className={cn(badge, 'bg-stone-100 text-stone-600 ring-stone-200 line-through', className)}>Anulado</span>;
  }
  return record.seal ? (
    <span
      className={cn(badge, 'bg-brand-50 text-brand-800 ring-brand-200', compact && 'max-sm:p-1.5', className)}
      title={`Selado · registro nº ${record.seal.seq}`}
    >
      <Lock className="size-3" aria-hidden /> {label('Selado')}
    </span>
  ) : (
    <span
      className={cn(badge, 'bg-amber-50 text-amber-900 ring-amber-200', compact && 'max-sm:p-1.5', className)}
      title="Ainda pode ser corrigido; o selo vem em até 48 horas"
    >
      <Hourglass className="size-3" aria-hidden /> {label('Em correção')}
    </span>
  );
}
const badge = 'inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-xs font-semibold ring-1 ring-inset';

/** Explica o selo e mostra a "impressão digital" do registro. */
export function SealPanel({ record, canEdit }: { record: ServiceRecord; canEdit: boolean }) {
  const seal = useSealRecord(record.id);
  const toast = useToast();
  const [copied, setCopied] = useState(false);

  if (!record.seal) {
    const until = new Date(new Date(record.createdAt).getTime() + SEAL_AFTER_HOURS * 3600_000);
    return (
      <div className="rounded-xl bg-amber-50/70 p-4 ring-1 ring-amber-200">
        <p className="flex items-center gap-2 text-sm font-semibold text-amber-950">
          <Hourglass className="size-4" aria-hidden /> Aberto para correções
        </p>
        <p className="mt-1 text-sm leading-relaxed text-amber-950/80">
          Até {dateTime.format(until)} você pode corrigir e incluir fotos. Depois, o registro é selado: fica com uma impressão digital
          própria e não pode mais ser alterado sem que isso apareça.
        </p>
        {canEdit && (
          <Button
            variant="secondary"
            size="sm"
            className="mt-3"
            loading={seal.isPending}
            onClick={async () => {
              if (!window.confirm('Selar agora? Depois disso, o registro e as fotos não podem mais ser alterados.')) return;
              try {
                await seal.mutateAsync();
                toast.success('Registro selado.');
              } catch (err) {
                toast.error(errorMessage(err));
              }
            }}
          >
            <Lock className="size-3.5" aria-hidden /> Selar agora
          </Button>
        )}
      </div>
    );
  }

  const hash = record.seal.hash;
  return (
    <div className="rounded-xl bg-brand-50/60 p-4 ring-1 ring-brand-200">
      <p className="flex items-center gap-2 text-sm font-semibold text-brand-900">
        <Lock className="size-4" aria-hidden /> Selado em {formatDateTime(record.seal.sealedAt)} · registro nº {record.seal.seq}
      </p>
      <p className="mt-1 text-sm leading-relaxed text-brand-950/75">
        O conteúdo e as fotos estão travados. Qualquer alteração apareceria na conferência do histórico.
      </p>
      {/* O código interessa a quem confere (perito, comprador); para o dia a dia, fica recolhido. */}
      <details className="mt-2">
        <summary className="cursor-pointer text-[13px] font-medium text-brand-800 select-none hover:underline">Detalhes técnicos</summary>
        <p className="mt-1.5 text-[13px] leading-relaxed text-brand-950/75">
          Impressão digital (SHA-256) do conteúdo, das fotos e do registro anterior.
        </p>
        <div className="mt-1.5 flex items-center gap-2">
          <code
            className="min-w-0 flex-1 truncate rounded-md bg-white px-2 py-1.5 font-mono text-xs text-stone-700 ring-1 ring-brand-100"
            title={hash}
          >
            {hash}
          </code>
          <button
            type="button"
            className="rounded-md p-1.5 text-brand-800 hover:bg-white"
            aria-label="Copiar impressão digital"
            onClick={async () => {
              await navigator.clipboard.writeText(hash);
              setCopied(true);
              setTimeout(() => setCopied(false), 1500);
            }}
          >
            {copied ? <Check className="size-4" /> : <Copy className="size-4" />}
          </button>
        </div>
      </details>
    </div>
  );
}
