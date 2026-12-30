import { Link } from '@tanstack/react-router';
import { queryOptions, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, ChevronRight, X } from 'lucide-react';
import { onboardingSteps, type OnboardingStatus, type OnboardingStep, type OnboardingTrack } from '@zelo/shared';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/misc';
import { useToast } from '@/components/ui/toast';
import { api, errorMessage } from '@/lib/api';
import { cn } from '@/lib/cn';

export const onboardingQuery = queryOptions({
  queryKey: ['onboarding'],
  queryFn: () => api<{ onboarding: OnboardingStatus }>('GET', '/onboarding').then((r) => r.onboarding),
  staleTime: 0,
});

const STEPS: Record<OnboardingStep, { title: string; description: string; cta: string }> = {
  property: {
    title: 'Cadastre seu imóvel',
    description: 'Conte o que existe na casa e receba o plano de manutenção.',
    cta: 'Cadastrar',
  },
  email: {
    title: 'Confirme seu e-mail',
    description: 'Assim os lembretes e os avisos de garantia chegam até você.',
    cta: 'Reenviar e-mail',
  },
  document: {
    title: 'Guarde um documento do imóvel',
    description: 'Escritura, matrícula, habite-se ou manual do proprietário: tudo num lugar só, com aviso de vencimento.',
    cta: 'Guardar documento',
  },
  record: {
    title: 'Registre um serviço já feito',
    description: 'A última limpeza da caixa d’água, uma troca de chuveiro... com foto e nota fiscal.',
    cta: 'Registrar',
  },
  equipment: {
    title: 'Guarde uma garantia',
    description: 'Cadastre um equipamento (ar-condicionado, aquecedor) e avisamos antes da garantia acabar.',
    cta: 'Cadastrar equipamento',
  },
  share: {
    title: 'Convide quem divide a casa',
    description: 'Família, administradora ou quem cuida da manutenção, cada um com a própria conta.',
    cta: 'Convidar',
  },
  dossier: {
    title: 'Gere o dossiê do imóvel',
    description: 'O PDF com o histórico comprovável, para vender, alugar ou mostrar ao seguro.',
    cta: 'Gerar dossiê',
  },
  units: {
    title: 'Cadastre as unidades',
    description: 'Por andar, de uma vez. Cada unidade ganha o código que liga o apartamento do morador ao edifício.',
    cta: 'Cadastrar unidades',
  },
  residentDocs: {
    title: 'Libere um documento aos moradores',
    description: 'Convenção, regulamento, AVCB: os moradores veem no painel do edifício, sem acesso ao resto.',
    cta: 'Ver documentos',
  },
  link: {
    title: 'Entregue um código a um morador',
    description: 'Quando a primeira unidade ligar, o morador vê o plano das áreas comuns e comunica problemas por ali.',
    cta: 'Gerar código',
  },
  warranty: {
    title: 'Cadastre as garantias da construção',
    description: 'Os prazos do termo da construtora, com as manutenções que mantêm cada garantia valendo.',
    cta: 'Cadastrar garantia',
  },
};

/** O mesmo passo pode dizer coisas diferentes num edifício. */
const BUILDING_TEXT: Partial<Record<OnboardingStep, { title: string; description: string; cta: string }>> = {
  property: { title: 'Cadastre o edifício', description: 'Conte o que existe nas áreas comuns e receba o plano de manutenção.', cta: 'Cadastrar' },
  share: {
    title: 'Convide a gestão ou o conselho',
    description: 'Quem ajuda a administrar ou acompanha, cada um com a própria conta e o papel certo.',
    cta: 'Convidar',
  },
};

const textOf = (step: OnboardingStep, track: OnboardingTrack) => (track === 'building' && BUILDING_TEXT[step]) || STEPS[step];

function StepAction({ step, propertyId, track }: { step: OnboardingStep; propertyId: string | null; track: OnboardingTrack }) {
  const toast = useToast();
  const resend = useMutation({ mutationFn: () => api('POST', '/auth/resend-verification') });
  const cls =
    'inline-flex shrink-0 items-center gap-1 rounded-md px-2.5 py-1.5 text-sm font-semibold text-brand-700 hover:bg-brand-50';

  if (step === 'property') {
    return (
      <Link to="/app/imoveis/novo" className={cls}>
        {textOf('property', track).cta} <ChevronRight className="size-4" aria-hidden />
      </Link>
    );
  }
  if (step === 'email') {
    return (
      <button
        type="button"
        className={cls}
        disabled={resend.isPending}
        onClick={async () => {
          try {
            await resend.mutateAsync();
            toast.success('Enviamos um novo link de confirmação.');
          } catch (err) {
            toast.error(errorMessage(err));
          }
        }}
      >
        {STEPS.email.cta}
      </button>
    );
  }
  if (!propertyId) return null;
  const search =
    step === 'document' || step === 'residentDocs' || step === 'warranty'
      ? { aba: 'documentos' as const }
      : step === 'record'
        ? { aba: 'historico' as const }
        : step === 'equipment'
          ? { aba: 'equipamentos' as const }
          : step === 'units' || step === 'link'
            ? { aba: 'unidades' as const }
            : { abrir: step === 'share' ? ('pessoas' as const) : ('dossie' as const) };
  return (
    <Link to="/app/imoveis/$propertyId" params={{ propertyId }} search={search} className={cls}>
      {textOf(step, track).cta} <ChevronRight className="size-4" aria-hidden />
    </Link>
  );
}

/** Lista de primeiros passos da tela inicial. Some quando tudo está feito ou quando a pessoa fecha. */
export function GettingStarted() {
  const qc = useQueryClient();
  const status = useQuery(onboardingQuery);
  const dismiss = useMutation({
    mutationFn: () => api('POST', '/onboarding/dismiss'),
    onSuccess: () => qc.setQueryData(onboardingQuery.queryKey, (s?: OnboardingStatus) => s && { ...s, dismissed: true }),
  });

  // Quem só mora de aluguel não tem os passos de dono: a tela inicial já mostra o que importa.
  if (!status.data || status.data.dismissed || status.data.track === 'tenant') return null;
  const { done, propertyId } = status.data;
  const track = status.data.track ?? 'home';
  const steps = onboardingSteps(track);
  const count = steps.filter((s) => done[s]).length;
  if (count === steps.length) return null;
  const next = steps.find((s) => !done[s]);

  return (
    <Card>
      <div className="flex items-start justify-between gap-3 border-b border-stone-100 px-5 py-4 sm:px-6">
        <div className="min-w-0 flex-1">
          <h2 className="text-base font-semibold text-stone-900">Primeiros passos</h2>
          <p className="mt-0.5 text-sm text-stone-500">
            {count} de {steps.length} concluídos.{' '}
            {track === 'building' ? 'Cada passo deixa o painel dos moradores mais útil.' : 'Cada passo completa o passaporte do seu imóvel.'}
          </p>
          <div
            className="mt-3 h-1.5 overflow-hidden rounded-full bg-stone-100"
            role="progressbar"
            aria-label="Progresso dos primeiros passos"
            aria-valuemin={0}
            aria-valuemax={steps.length}
            aria-valuenow={count}
          >
            <div className="h-full rounded-full bg-brand-600 transition-all" style={{ width: `${(count / steps.length) * 100}%` }} />
          </div>
        </div>
        <Button
          variant="ghost"
          size="sm"
          aria-label="Ocultar primeiros passos"
          title="Ocultar"
          loading={dismiss.isPending}
          onClick={() => dismiss.mutate()}
        >
          <X className="size-4" aria-hidden />
        </Button>
      </div>
      <ol className="divide-y divide-stone-100">
        {steps.map((step) => (
          <li key={step} className={cn('flex items-center gap-3 px-5 py-3.5 sm:px-6', step === next && 'bg-brand-50/40')}>
            <span
              className={cn(
                'grid size-7 shrink-0 place-items-center rounded-full text-xs font-semibold',
                done[step] ? 'bg-brand-600 text-white' : 'ring-1 ring-stone-300 text-stone-500 ring-inset',
              )}
              aria-hidden
            >
              {done[step] ? <Check className="size-4" /> : steps.indexOf(step) + 1}
            </span>
            <span className="min-w-0 flex-1">
              <span className={cn('block text-sm font-medium', done[step] ? 'text-stone-400 line-through' : 'text-stone-900')}>
                {textOf(step, track).title}
                <span className="sr-only">{done[step] ? ' (concluído)' : ''}</span>
              </span>
              {!done[step] && <span className="mt-0.5 block text-[13px] leading-snug text-stone-500">{textOf(step, track).description}</span>}
            </span>
            {!done[step] && <StepAction step={step} propertyId={propertyId} track={track} />}
          </li>
        ))}
      </ol>
      {propertyId && track === 'home' && (
        <div className="border-t border-stone-100 px-5 py-3 sm:px-6">
          <Link
            to="/app/imoveis/$propertyId"
            params={{ propertyId }}
            search={{ abrir: 'passaporte' }}
            className="inline-flex items-center gap-1 text-sm font-semibold text-brand-700 hover:underline"
          >
            Ver o que falta no passaporte do imóvel <ChevronRight className="size-4" aria-hidden />
          </Link>
        </div>
      )}
    </Card>
  );
}
