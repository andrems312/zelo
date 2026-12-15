import { Check } from 'lucide-react';
import {
  BR_STATES,
  FEATURES,
  PROPERTY_KIND_LABEL,
  PROPERTY_KINDS,
  type FeatureKey,
  type PropertyKind,
} from '@zelo/shared';
import { Field, SelectField } from '@/components/ui/field';
import { cn } from '@/lib/cn';
import { KIND_ICON } from './ui';

export interface PropertyFormValues {
  name: string;
  kind: PropertyKind | '';
  city: string;
  state: string;
  builtYear: string;
  handoverDate: string;
  features: FeatureKey[];
}

/** Converte os valores do formulário (texto) no formato da API. */
export function toPropertyInput(v: PropertyFormValues) {
  return {
    name: v.name,
    kind: v.kind as PropertyKind,
    city: v.city || null,
    state: (v.state || null) as (typeof BR_STATES)[number] | null,
    builtYear: v.builtYear ? Number(v.builtYear) : null,
    handoverDate: v.handoverDate || null,
    features: v.features,
  };
}

export function KindPicker({
  value,
  onChange,
  error,
}: {
  value: PropertyKind | '';
  onChange: (kind: PropertyKind) => void;
  error?: string;
}) {
  return (
    <fieldset>
      <legend className="mb-1.5 block text-sm font-medium text-stone-800">Tipo</legend>
      <div className="grid grid-cols-2 gap-3" role="radiogroup">
        {PROPERTY_KINDS.map((kind) => {
          const Icon = KIND_ICON[kind];
          const selected = value === kind;
          return (
            <button
              key={kind}
              type="button"
              role="radio"
              aria-checked={selected}
              name="kind"
              onClick={() => onChange(kind)}
              className={cn(
                'flex items-center gap-3 rounded-xl p-4 text-left ring-1 transition-colors',
                selected ? 'bg-brand-50 ring-2 ring-brand-600' : 'bg-white ring-stone-300 hover:bg-stone-50',
              )}
            >
              <Icon className={cn('size-6', selected ? 'text-brand-700' : 'text-stone-500')} aria-hidden />
              <span className="font-semibold text-stone-900">{PROPERTY_KIND_LABEL[kind]}</span>
            </button>
          );
        })}
      </div>
      {error && <p className="mt-1.5 text-sm text-red-700">{error}</p>}
    </fieldset>
  );
}

export function PropertyDetailsFields({
  values,
  errors,
  set,
}: {
  values: PropertyFormValues;
  errors: Record<string, string>;
  set: <K extends keyof PropertyFormValues>(key: K, value: PropertyFormValues[K]) => void;
}) {
  return (
    <div className="space-y-5">
      <KindPicker value={values.kind} onChange={(k) => set('kind', k)} error={errors.kind} />
      <Field
        label="Nome do imóvel"
        name="name"
        placeholder={values.kind === 'house' ? 'Ex.: Casa da praia' : 'Ex.: Apartamento Pinheiros'}
        hint="Só para você identificar. Útil se tiver mais de um."
        value={values.name}
        error={errors.name}
        onChange={(e) => set('name', e.target.value)}
      />
      <div className="grid gap-5 sm:grid-cols-[1fr_140px]">
        <Field
          label="Cidade (opcional)"
          name="city"
          autoComplete="address-level2"
          value={values.city}
          error={errors.city}
          onChange={(e) => set('city', e.target.value)}
        />
        <SelectField
          label="Estado"
          name="state"
          value={values.state}
          error={errors.state}
          onChange={(e) => set('state', e.target.value)}
        >
          <option value="">—</option>
          {BR_STATES.map((uf) => (
            <option key={uf} value={uf}>
              {uf}
            </option>
          ))}
        </SelectField>
      </div>
      <div className="grid gap-5 sm:grid-cols-2">
        <Field
          label="Ano de construção (opcional)"
          name="builtYear"
          inputMode="numeric"
          maxLength={4}
          value={values.builtYear}
          error={errors.builtYear}
          onChange={(e) => set('builtYear', e.target.value.replace(/\D/g, ''))}
        />
        <Field
          label="Entrega das chaves (opcional)"
          name="handoverDate"
          type="date"
          hint="Para imóvel novo: o plano começa a contar daqui."
          value={values.handoverDate}
          error={errors.handoverDate}
          onChange={(e) => set('handoverDate', e.target.value)}
        />
      </div>
    </div>
  );
}

export function FeaturePicker({ value, onChange }: { value: FeatureKey[]; onChange: (next: FeatureKey[]) => void }) {
  const selected = new Set(value);
  function toggle(key: FeatureKey) {
    const next = new Set(selected);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    onChange([...next]);
  }
  return (
    <ul className="grid gap-2.5 sm:grid-cols-2">
      {FEATURES.map((f) => {
        const on = selected.has(f.key);
        return (
          <li key={f.key}>
            <button
              type="button"
              role="checkbox"
              aria-checked={on}
              onClick={() => toggle(f.key)}
              className={cn(
                'flex h-full w-full items-start gap-3 rounded-xl p-3.5 text-left ring-1 transition-colors',
                on ? 'bg-brand-50 ring-brand-300' : 'bg-white ring-stone-200 hover:bg-stone-50',
              )}
            >
              <span
                className={cn(
                  'mt-0.5 grid size-5 shrink-0 place-items-center rounded-md ring-1',
                  on ? 'bg-brand-700 text-white ring-brand-700' : 'bg-white ring-stone-300',
                )}
                aria-hidden
              >
                {on && <Check className="size-3.5" strokeWidth={3} />}
              </span>
              <span className="min-w-0">
                <span className="block text-sm font-medium text-stone-900">{f.label}</span>
                {'hint' in f && f.hint && <span className="mt-0.5 block text-xs text-stone-500">{f.hint}</span>}
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}
