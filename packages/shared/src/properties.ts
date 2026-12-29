import { z } from 'zod';
import { CATEGORIES, FEATURE_KEYS, PROPERTY_KINDS, type Category, type PropertyKind, type Responsible } from './catalog';
import { isIsoDate, type IntervalUnit, type IsoDate } from './dates';
import type { PassportSummary } from './passport';
import type { TaskStatus } from './plan';
import { PASSWORD_MAX_LENGTH } from './auth';

export const BR_STATES = [
  'AC', 'AL', 'AP', 'AM', 'BA', 'CE', 'DF', 'ES', 'GO', 'MA', 'MT', 'MS', 'MG', 'PA',
  'PB', 'PR', 'PE', 'PI', 'RJ', 'RN', 'RS', 'RO', 'RR', 'SC', 'SP', 'SE', 'TO',
] as const;

export const isoDateSchema = z
  .string({ error: 'Informe uma data.' })
  .refine(isIsoDate, { error: 'Informe uma data válida.' });

/**
 * Versão "editar" de um schema de criação: todos os campos opcionais e SEM os valores
 * padrão. Com `.partial()` puro, o Zod ainda aplica o padrão (ex.: categoria "Outros")
 * a quem não mandou o campo, e um PATCH que só troca o nome zeraria a categoria.
 */
export function patchSchema<T extends z.ZodObject>(schema: T): ReturnType<T['partial']> {
  const shape = Object.fromEntries(
    Object.entries(schema.shape).map(([key, field]) => [
      key,
      (field instanceof z.ZodDefault ? (field.unwrap() as z.ZodType) : (field as z.ZodType)).optional(),
    ]),
  );
  return z.object(shape) as unknown as ReturnType<T['partial']>;
}

export const optionalText = (max: number, message: string) =>
  z
    .string()
    .trim()
    .max(max, message)
    .transform((v) => v || null)
    .nullable()
    .optional();

const currentYear = new Date().getFullYear();

/** Área em m², aceita até duas casas decimais. */
const areaSchema = z
  .number({ error: 'Informe a área em m².' })
  .positive('Informe a área em m².')
  .max(1_000_000, 'Área grande demais.')
  // Tolerância para o erro de ponto flutuante (72.45 * 100 = 7245.000000000001).
  .refine((v) => Math.abs(Math.round(v * 100) - v * 100) < 1e-6, 'Use no máximo duas casas decimais.')
  .nullable()
  .optional();

const countSchema = (what: string) =>
  z
    .number({ error: `Informe o número de ${what}.` })
    .int(`Informe o número de ${what}.`)
    .min(0, `Informe o número de ${what}.`)
    .max(99, `Número de ${what} grande demais.`)
    .nullable()
    .optional();

/** CEP com ou sem hífen; guardado como 00000-000. */
export const postalCodeSchema = z
  .string()
  .trim()
  .transform((v) => v.replace(/\D/g, ''))
  .refine((v) => v === '' || v.length === 8, 'O CEP tem 8 números.')
  .transform((v) => (v ? `${v.slice(0, 5)}-${v.slice(5)}` : null))
  .nullable()
  .optional();

/**
 * Identificação do imóvel: o que um cartório, a prefeitura ou um comprador perguntam.
 * Tudo opcional. Só quem tem acesso ao imóvel vê estes dados.
 */
export const propertyIdentityShape = {
  street: optionalText(120, 'Endereço longo demais.'),
  streetNumber: optionalText(12, 'Número longo demais.'),
  complement: optionalText(60, 'Complemento longo demais.'),
  neighborhood: optionalText(80, 'Bairro longo demais.'),
  postalCode: postalCodeSchema,
  registryNumber: optionalText(40, 'Número da matrícula longo demais.'),
  registryOffice: optionalText(120, 'Nome do cartório longo demais.'),
  municipalTaxId: optionalText(40, 'Inscrição longa demais.'),
  privateAreaM2: areaSchema,
  landAreaM2: areaSchema,
  bedrooms: countSchema('quartos'),
  bathrooms: countSchema('banheiros'),
  parkingSpaces: countSchema('vagas'),
  builderName: optionalText(120, 'Nome da construtora longo demais.'),
  developmentName: optionalText(120, 'Nome longo demais.'),
};
export type PropertyIdentityKey = keyof typeof propertyIdentityShape;
export const PROPERTY_IDENTITY_KEYS = Object.keys(propertyIdentityShape) as PropertyIdentityKey[];

/** Nomes dos campos de identificação, para dizer o que mudou sem mostrar o valor novo. */
export const PROPERTY_IDENTITY_LABELS: Record<PropertyIdentityKey, string> = {
  street: 'Rua',
  streetNumber: 'Número',
  complement: 'Complemento',
  neighborhood: 'Bairro',
  postalCode: 'CEP',
  registryNumber: 'Matrícula',
  registryOffice: 'Cartório',
  municipalTaxId: 'Inscrição imobiliária',
  privateAreaM2: 'Área privativa ou construída',
  landAreaM2: 'Área do terreno',
  bedrooms: 'Quartos',
  bathrooms: 'Banheiros',
  parkingSpaces: 'Vagas',
  builderName: 'Construtora',
  developmentName: 'Condomínio ou empreendimento',
};

export interface PropertyIdentity {
  street: string | null;
  streetNumber: string | null;
  complement: string | null;
  neighborhood: string | null;
  postalCode: string | null;
  registryNumber: string | null;
  registryOffice: string | null;
  municipalTaxId: string | null;
  privateAreaM2: number | null;
  landAreaM2: number | null;
  bedrooms: number | null;
  bathrooms: number | null;
  parkingSpaces: number | null;
  builderName: string | null;
  developmentName: string | null;
}

/** "Rua Fradique Coutinho, 1200, apto 82 · Pinheiros" (ou null sem endereço). */
export function formatAddress(i: Pick<PropertyIdentity, 'street' | 'streetNumber' | 'complement' | 'neighborhood'>) {
  if (!i.street) return null;
  const line = [i.street, i.streetNumber, i.complement].filter(Boolean).join(', ');
  return i.neighborhood ? `${line} · ${i.neighborhood}` : line;
}

export const propertyInput = z.object({
  name: z
    .string({ error: 'Dê um nome ao imóvel.' })
    .trim()
    .min(2, 'Dê um nome com pelo menos 2 caracteres.')
    .max(60, 'O nome pode ter no máximo 60 caracteres.'),
  kind: z.enum(PROPERTY_KINDS, { error: 'Escolha o tipo do imóvel.' }),
  city: optionalText(80, 'Cidade longa demais.'),
  state: z.enum(BR_STATES, { error: 'Escolha um estado válido.' }).nullable().optional(),
  builtYear: z
    .number({ error: 'Informe um ano válido.' })
    .int('Informe um ano válido.')
    .min(1800, 'Informe um ano válido.')
    .max(currentYear + 5, 'Informe um ano válido.')
    .nullable()
    .optional(),
  handoverDate: isoDateSchema.nullable().optional(),
  features: z.array(z.enum(FEATURE_KEYS)).max(FEATURE_KEYS.length).default([]),
  ...propertyIdentityShape,
});
export type PropertyInput = z.input<typeof propertyInput>;

export const updatePropertyInput = patchSchema(propertyInput);
export type UpdatePropertyInput = z.input<typeof updatePropertyInput>;

/** Por quanto tempo um imóvel fica na lixeira antes da exclusão definitiva. */
export const PROPERTY_TRASH_DAYS = 30;

/** Mover para a lixeira (e restaurar) pede a senha do proprietário. */
export const trashPropertyInput = z.object({
  password: z.string().min(1, 'Informe sua senha.').max(PASSWORD_MAX_LENGTH),
});
export type TrashPropertyInput = z.infer<typeof trashPropertyInput>;

/** Imóvel na lixeira, como o proprietário vê. */
export interface TrashedProperty {
  id: string;
  name: string;
  kind: PropertyKind;
  city: string | null;
  state: string | null;
  deletedAt: string;
  /** A partir daqui a exclusão é definitiva e não dá mais para restaurar. */
  purgeAfter: string;
  /** Pessoas que perderam o acesso enquanto o imóvel está na lixeira (sem contar o proprietário). */
  memberCount: number;
}

export const costCentsSchema = z
  .number({ error: 'Informe um valor válido.' })
  .int('Informe um valor válido.')
  .min(0, 'O valor não pode ser negativo.')
  .max(1_000_000_000, 'Valor alto demais.');

const intervalUnits = ['week', 'month', 'year'] as const satisfies readonly IntervalUnit[];

export const taskInput = z.object({
  title: z
    .string({ error: 'Dê um nome à tarefa.' })
    .trim()
    .min(3, 'Use pelo menos 3 caracteres.')
    .max(120, 'Use no máximo 120 caracteres.'),
  description: optionalText(2000, 'Descrição longa demais.'),
  category: z.enum(Object.keys(CATEGORIES) as [Category, ...Category[]]).default('other'),
  responsible: z.enum(['owner', 'professional']).default('owner'),
  intervalValue: z
    .number({ error: 'Informe a frequência.' })
    .int('Use um número inteiro.')
    .min(1, 'Use pelo menos 1.')
    .max(120, 'Use no máximo 120.'),
  intervalUnit: z.enum(intervalUnits),
  nextDueDate: isoDateSchema,
  /** Quanto costuma custar cada vez: usado na previsão de gastos. */
  estimatedCostCents: costCentsSchema.nullable().optional(),
});
export type TaskInput = z.input<typeof taskInput>;

export const updateTaskInput = patchSchema(taskInput).extend({ active: z.boolean().optional() });
export type UpdateTaskInput = z.input<typeof updateTaskInput>;

/** Valor em centavos (inteiro), para nunca somar dinheiro com ponto flutuante. */

/** Detalhes do serviço que acompanham a conclusão de uma tarefa (todos opcionais). */
export const serviceDetailsInput = z.object({
  providerId: z.uuid().nullable().optional(),
  /** Equipamento atendido (ex.: o ar-condicionado da sala na limpeza de filtros). */
  equipmentId: z.uuid().nullable().optional(),
  costCents: costCentsSchema.nullable().optional(),
  warrantyUntil: isoDateSchema.nullable().optional(),
});

export const completeTaskInput = z
  .object({
    doneOn: isoDateSchema,
    notes: optionalText(1000, 'Observação longa demais.'),
  })
  .extend(serviceDetailsInput.shape);
export type CompleteTaskInput = z.input<typeof completeTaskInput>;

export type MemberRole = 'owner' | 'editor' | 'viewer' | 'tenant' | 'professional';

export interface PropertySummary {
  id: string;
  name: string;
  kind: PropertyKind;
  city: string | null;
  state: string | null;
  builtYear: number | null;
  handoverDate: IsoDate | null;
  features: string[];
  identity: PropertyIdentity;
  role: MemberRole;
  /**
   * Preenchido para quem vendeu o imóvel e ficou só com o histórico: a data da venda. Plano,
   * passaporte e pessoas vêm zerados; a pessoa vê só os serviços registrados até essa data.
   */
  historyUntil: string | null;
  /** Pessoas com acesso, contando o proprietário. */
  memberCount: number;
  createdAt: string;
  /** `records`: serviços registrados (não anulados). Sem eles, "em dia" não é mostrado. */
  stats: { total: number; overdue: number; dueSoon: number; nextDueDate: IsoDate | null; records: number };
  passport: PassportSummary;
  /** Quando o proprietário conferiu os dados do imóvel; null se nunca (ou desde a última venda). */
  dataConfirmedAt: string | null;
}

export interface MaintenanceTask {
  id: string;
  propertyId: string;
  templateKey: string | null;
  title: string;
  description: string | null;
  category: Category;
  responsible: Responsible;
  intervalValue: number;
  intervalUnit: IntervalUnit;
  nextDueDate: IsoDate;
  lastDoneOn: IsoDate | null;
  estimatedCostCents: number | null;
  /** Durante a locação, a tarefa é do inquilino (o proprietário decide, conforme o contrato). */
  tenantDuty: boolean;
  active: boolean;
  status: TaskStatus;
}

export interface TaskCompletion {
  id: string;
  doneOn: IsoDate;
  notes: string | null;
  createdAt: string;
  createdByName: string | null;
  /** Veio de um serviço registrado à parte: desfazer só desliga o serviço da tarefa, sem apagá-lo. */
  fromRecord: boolean;
  /** O serviço foi registrado por um proprietário anterior: a ligação com o plano fica como ele deixou. */
  fromPreviousOwner: boolean;
  /** Registro de serviço criado junto com a conclusão (fotos, custo, selo). */
  record: {
    id: string;
    providerName: string | null;
    costCents: number | null;
    attachmentCount: number;
    sealed: boolean;
    voided: boolean;
  } | null;
}

export interface AgendaItem {
  taskId: string;
  propertyId: string;
  propertyName: string;
  title: string;
  category: Category;
  dueDate: IsoDate;
  status: TaskStatus;
  /** true para ocorrências futuras projetadas a partir da recorrência. */
  projected: boolean;
}

// Tipos de aviso: ver notifications.ts.
