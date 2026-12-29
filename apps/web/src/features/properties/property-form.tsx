import { Check } from 'lucide-react';
import {
  BR_STATES,
  featureHint,
  featuresFor,
  PROPERTY_IDENTITY_KEYS,
  PROPERTY_KIND_LABEL,
  PROPERTY_KINDS,
  UNIT_KINDS,
  type FeatureKey,
  type PropertyIdentity,
  type PropertyIdentityKey,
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
  kinds = PROPERTY_KINDS,
}: {
  value: PropertyKind | '';
  onChange: (kind: PropertyKind) => void;
  error?: string;
  kinds?: readonly PropertyKind[];
}) {
  return (
    <fieldset>
      <legend className="mb-1.5 block text-sm font-medium text-stone-800">Tipo</legend>
      <div className={cn('grid gap-3', kinds.length === 3 ? 'sm:grid-cols-3' : 'grid-cols-2')} role="radiogroup">
        {kinds.map((kind) => {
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
              <span className="min-w-0">
                <span className="block font-semibold text-stone-900">{PROPERTY_KIND_LABEL[kind]}</span>
                {kind === 'building' && <span className="block text-xs text-stone-500">Áreas comuns, para síndico e gestão</span>}
              </span>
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
  editing = false,
}: {
  values: PropertyFormValues;
  errors: Record<string, string>;
  set: <K extends keyof PropertyFormValues>(key: K, value: PropertyFormValues[K]) => void;
  /** Num imóvel já criado, edifício e unidade não se trocam. */
  editing?: boolean;
}) {
  const kinds = !editing ? PROPERTY_KINDS : values.kind === 'building' ? (['building'] as const) : UNIT_KINDS;
  return (
    <div className="space-y-5">
      {kinds.length > 1 && <KindPicker value={values.kind} onChange={(k) => set('kind', k)} error={errors.kind} kinds={kinds} />}
      <Field
        label={values.kind === 'building' ? 'Nome do edifício' : 'Nome do imóvel'}
        name="name"
        placeholder={
          values.kind === 'house' ? 'Ex.: Casa da praia' : values.kind === 'building' ? 'Ex.: Edifício Jardim Pinheiros' : 'Ex.: Apartamento Pinheiros'
        }
        hint={
          values.kind === 'building'
            ? 'Os moradores veem este nome no painel do edifício.'
            : 'Só para você identificar. Útil se tiver mais de um.'
        }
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

export function FeaturePicker({
  value,
  onChange,
  kind,
}: {
  value: FeatureKey[];
  onChange: (next: FeatureKey[]) => void;
  kind: PropertyKind;
}) {
  const selected = new Set(value);
  function toggle(key: FeatureKey) {
    const next = new Set(selected);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    onChange([...next]);
  }
  return (
    <ul className="grid gap-2.5 sm:grid-cols-2">
      {featuresFor(kind).map((f) => {
        const on = selected.has(f.key as FeatureKey);
        const hint = featureHint(f, kind);
        return (
          <li key={f.key}>
            <button
              type="button"
              role="checkbox"
              aria-checked={on}
              onClick={() => toggle(f.key as FeatureKey)}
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
                {hint && <span className="mt-0.5 block text-xs text-stone-500">{hint}</span>}
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

// ---------------------------------------------------------------------------
// Identificação do imóvel
// ---------------------------------------------------------------------------

export type IdentityFormValues = Record<PropertyIdentityKey, string>;

const NUMERIC: PropertyIdentityKey[] = ['privateAreaM2', 'landAreaM2', 'bedrooms', 'bathrooms', 'parkingSpaces'];

export function identityToForm(identity: PropertyIdentity): IdentityFormValues {
  return Object.fromEntries(
    PROPERTY_IDENTITY_KEYS.map((k) => {
      const v = identity[k];
      return [k, v === null ? '' : typeof v === 'number' ? String(v).replace('.', ',') : v];
    }),
  ) as IdentityFormValues;
}

/** "1.234,56" ou "72,5" → número. Texto inválido segue como está, para a API explicar o erro. */
function parseDecimal(text: string): number | string {
  const t = text.trim();
  const normalized = t.includes(',') ? t.replace(/\./g, '').replace(',', '.') : t;
  const n = Number(normalized);
  return Number.isFinite(n) ? n : t;
}

export function formToIdentity(v: IdentityFormValues) {
  return Object.fromEntries(
    PROPERTY_IDENTITY_KEYS.map((k) => {
      const text = v[k].trim();
      if (!text) return [k, null];
      return [k, NUMERIC.includes(k) ? parseDecimal(text) : text];
    }),
  );
}

/** Endereço, registro, características e origem: o que cartório, prefeitura ou comprador perguntam. */
export function IdentityFields({
  values,
  errors,
  set,
  kind,
}: {
  values: IdentityFormValues;
  errors: Record<string, string>;
  set: (key: PropertyIdentityKey, value: string) => void;
  kind: PropertyKind | '';
}) {
  const field = (key: PropertyIdentityKey) => ({
    name: key,
    value: values[key],
    error: errors[key],
    onChange: (e: React.ChangeEvent<HTMLInputElement>) => set(key, e.target.value),
  });
  const heading = 'text-xs font-semibold tracking-wide text-stone-500 uppercase';
  return (
    <div className="space-y-7">
      <section className="space-y-5">
        <h3 className={heading}>Endereço</h3>
        <div className="grid gap-5 sm:grid-cols-[1fr_120px]">
          <Field label="Rua ou avenida" autoComplete="address-line1" {...field('street')} />
          <Field label="Número" {...field('streetNumber')} />
        </div>
        <div className="grid gap-5 sm:grid-cols-3">
          <Field
            label="Complemento"
            placeholder={kind === 'apartment' ? 'Ex.: apto 82, bloco B' : kind === 'building' ? 'Ex.: torre A' : 'Ex.: casa 2'}
            {...field('complement')}
          />
          <Field label="Bairro" {...field('neighborhood')} />
          <Field label="CEP" inputMode="numeric" autoComplete="postal-code" placeholder="00000-000" maxLength={9} {...field('postalCode')} />
        </div>
      </section>
      <section className="space-y-5">
        <h3 className={heading}>Registro</h3>
        <div className="grid gap-5 sm:grid-cols-2">
          <Field label="Matrícula" hint="Está na certidão de matrícula do imóvel." {...field('registryNumber')} />
          <Field label="Cartório de Registro de Imóveis" placeholder="Ex.: 10º RI de São Paulo" {...field('registryOffice')} />
        </div>
        <Field label="Inscrição imobiliária (IPTU)" hint="Está no carnê do IPTU." className="sm:max-w-sm" {...field('municipalTaxId')} />
      </section>
      <section className="space-y-5">
        <h3 className={heading}>Características</h3>
        <div className="grid gap-5 sm:grid-cols-2">
          <Field label={kind === 'apartment' ? 'Área privativa (m²)' : 'Área construída (m²)'} inputMode="decimal" placeholder="Ex.: 72,45" {...field('privateAreaM2')} />
          <Field label="Área do terreno (m²)" inputMode="decimal" {...field('landAreaM2')} />
        </div>
        {kind !== 'building' && (
          <div className="grid grid-cols-3 gap-5">
            <Field label="Quartos" inputMode="numeric" maxLength={2} {...field('bedrooms')} />
            <Field label="Banheiros" inputMode="numeric" maxLength={2} {...field('bathrooms')} />
            <Field label="Vagas" inputMode="numeric" maxLength={2} {...field('parkingSpaces')} />
          </div>
        )}
      </section>
      <section className="space-y-5">
        <h3 className={heading}>Origem</h3>
        <div className="grid gap-5 sm:grid-cols-2">
          <Field label="Construtora" {...field('builderName')} />
          <Field
            label={kind === 'apartment' || kind === 'building' ? 'Condomínio ou empreendimento' : 'Loteamento ou condomínio'}
            {...field('developmentName')}
          />
        </div>
      </section>
    </div>
  );
}
