import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from '@tanstack/react-router';
import { ArrowLeft, ArrowRight, User, Wrench } from 'lucide-react';
import {
  CATEGORIES,
  defaultFeatures,
  formatInterval,
  propertyInput,
  templatesFor,
  type Category,
  type PropertyKind,
} from '@zelo/shared';
import { Button } from '@/components/ui/button';
import { Alert, Card } from '@/components/ui/misc';
import { useToast } from '@/components/ui/toast';
import {
  FeaturePicker,
  PropertyDetailsFields,
  toPropertyInput,
  type PropertyFormValues,
} from '@/features/properties/property-form';
import { useCreateProperty } from '@/features/properties/queries';
import { CategoryIcon } from '@/features/properties/ui';
import { ApiError, errorMessage } from '@/lib/api';
import { cn } from '@/lib/cn';

const STEPS = ['Sobre o imóvel', 'O que existe nele', 'Seu plano'] as const;

export function NewPropertyPage() {
  const navigate = useNavigate();
  const toast = useToast();
  const create = useCreateProperty();
  const [step, setStep] = useState(0);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [featuresTouched, setFeaturesTouched] = useState(false);
  const [values, setValues] = useState<PropertyFormValues>({
    name: '',
    kind: '',
    city: '',
    state: '',
    builtYear: '',
    handoverDate: '',
    features: [],
  });

  function set<K extends keyof PropertyFormValues>(key: K, value: PropertyFormValues[K]) {
    setValues((v) => {
      const next = { ...v, [key]: value };
      // Ao escolher o tipo, sugerimos as características comuns, até a pessoa mexer nelas.
      // Entre edifício e unidade as características são outras: recomeça das sugeridas.
      const switchedScope = key === 'kind' && (v.kind === 'building') !== (value === 'building');
      if (key === 'kind' && (!featuresTouched || switchedScope)) next.features = defaultFeatures(value as PropertyKind);
      return next;
    });
    setErrors(({ [key]: _removed, ...rest }) => rest);
  }

  // Ao trocar de etapa, volta ao topo (no celular, o botão fica no fim da página).
  useEffect(() => {
    window.scrollTo({ top: 0 });
  }, [step]);

  const plan = useMemo(() => templatesFor((values.kind || 'apartment') as PropertyKind, values.features), [values.kind, values.features]);
  const grouped = useMemo(() => {
    const map = new Map<Category, typeof plan>();
    for (const t of plan) map.set(t.category, [...(map.get(t.category) ?? []), t]);
    return [...map.entries()];
  }, [plan]);

  function validateDetails() {
    const parsed = propertyInput.safeParse(toPropertyInput(values));
    if (parsed.success) return true;
    const next: Record<string, string> = {};
    for (const issue of parsed.error.issues) next[String(issue.path[0])] ??= issue.message;
    setErrors(next);
    return false;
  }

  async function submit() {
    setFormError(null);
    try {
      const property = await create.mutateAsync(toPropertyInput(values));
      toast.success(`Plano criado com ${property.stats.total} manutenções.`);
      await navigate({ to: '/app/imoveis/$propertyId', params: { propertyId: property.id }, replace: true });
    } catch (err) {
      if (err instanceof ApiError && err.fields) {
        setErrors(err.fields);
        setStep(0);
      } else {
        setFormError(errorMessage(err));
      }
    }
  }

  return (
    <div className="mx-auto max-w-2xl">
      <Link
        to="/app/imoveis"
        className="mb-4 inline-flex items-center gap-1.5 text-sm font-medium text-stone-600 hover:text-stone-900"
      >
        <ArrowLeft className="size-4" aria-hidden /> Imóveis
      </Link>
      <h1 className="text-2xl font-bold tracking-tight text-stone-900 sm:text-[28px]">Cadastrar imóvel</h1>

      <ol className="mt-6 mb-6 flex gap-2" aria-label="Etapas">
        {STEPS.map((label, i) => (
          <li key={label} className="flex-1" aria-current={i === step ? 'step' : undefined}>
            <div className={cn('h-1.5 rounded-full', i <= step ? 'bg-brand-600' : 'bg-stone-200')} />
            <p className={cn('mt-2 text-xs font-medium', i === step ? 'text-brand-800' : 'text-stone-500')}>
              <span className="sr-only">Etapa {i + 1}: </span>
              {label}
            </p>
          </li>
        ))}
      </ol>

      <Card className="p-5 sm:p-7">
        {formError && (
          <Alert tone="error" className="mb-5">
            {formError}
          </Alert>
        )}

        {step === 0 && (
          <form
            noValidate
            onSubmit={(e) => {
              e.preventDefault();
              if (validateDetails()) setStep(1);
            }}
          >
            <PropertyDetailsFields values={values} errors={errors} set={set} />
            <div className="mt-8 flex justify-end">
              <Button type="submit" size="lg">
                Continuar <ArrowRight className="size-4" aria-hidden />
              </Button>
            </div>
          </form>
        )}

        {step === 1 && (
          <div>
            <h2 className="text-lg font-semibold text-stone-900">
              {values.kind === 'building' ? 'O que o edifício tem nas áreas comuns?' : 'O que existe no seu imóvel?'}
            </h2>
            <p className="mt-1 mb-5 text-sm text-stone-600">
              Marque o que você tem. Cada item acrescenta as manutenções que ele exige. Dá para mudar depois.
              {values.kind === 'building' &&
                ' As periodicidades são pontos de partida: as que dependem de lei local ou do Corpo de Bombeiros vêm marcadas para você confirmar.'}
            </p>
            <FeaturePicker
              kind={(values.kind || 'apartment') as PropertyKind}
              value={values.features}
              onChange={(f) => {
                setFeaturesTouched(true);
                set('features', f);
              }}
            />
            <div className="mt-8 flex justify-between gap-3">
              <Button variant="ghost" size="lg" onClick={() => setStep(0)}>
                <ArrowLeft className="size-4" aria-hidden /> Voltar
              </Button>
              <Button size="lg" onClick={() => setStep(2)}>
                Ver meu plano <ArrowRight className="size-4" aria-hidden />
              </Button>
            </div>
          </div>
        )}

        {step === 2 && (
          <div>
            <h2 className="text-lg font-semibold text-stone-900">
              Seu plano tem {plan.length} manutenções
            </h2>
            <p className="mt-1 text-sm text-stone-600">
              Periodicidades de referência de manuais de uso e manutenção e de fabricantes. Você pode ajustar cada uma
              depois, inclusive informar quando já fez.
            </p>
            <div className="mt-5 space-y-5">
              {grouped.map(([category, templates]) => (
                <section key={category}>
                  <h3 className="mb-2 text-xs font-semibold tracking-wide text-stone-500 uppercase">
                    {CATEGORIES[category]}
                  </h3>
                  <ul className="divide-y divide-stone-100 rounded-xl ring-1 ring-stone-200">
                    {templates.map((t) => (
                      <li key={t.key} className="flex items-center gap-3 px-3.5 py-3">
                        <CategoryIcon category={t.category} className="size-9" />
                        <div className="min-w-0 flex-1">
                          <p className="text-sm font-medium text-stone-900">{t.title}</p>
                          <p className="mt-0.5 flex items-center gap-1.5 text-xs text-stone-500">
                            {formatInterval(t.interval.value, t.interval.unit)} ·
                            {t.responsible === 'owner' ? (
                              <>
                                <User className="size-3" aria-hidden /> Você mesmo
                              </>
                            ) : (
                              <>
                                <Wrench className="size-3" aria-hidden /> Profissional
                              </>
                            )}
                          </p>
                        </div>
                      </li>
                    ))}
                  </ul>
                </section>
              ))}
            </div>
            <div className="mt-8 flex justify-between gap-3">
              <Button variant="ghost" size="lg" onClick={() => setStep(1)}>
                <ArrowLeft className="size-4" aria-hidden /> Voltar
              </Button>
              <Button size="lg" loading={create.isPending} onClick={submit}>
                Criar meu plano
              </Button>
            </div>
          </div>
        )}
      </Card>
    </div>
  );
}
