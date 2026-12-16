import { z } from 'zod';
import { CATEGORIES, FEATURE_KEYS, PROPERTY_KINDS, type Category, type PropertyKind, type Responsible } from './catalog';
import { isIsoDate, type IntervalUnit, type IsoDate } from './dates';
import type { TaskStatus } from './plan';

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
});
export type PropertyInput = z.input<typeof propertyInput>;

export const updatePropertyInput = patchSchema(propertyInput);
export type UpdatePropertyInput = z.input<typeof updatePropertyInput>;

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
});
export type TaskInput = z.input<typeof taskInput>;

export const updateTaskInput = patchSchema(taskInput).extend({ active: z.boolean().optional() });
export type UpdateTaskInput = z.input<typeof updateTaskInput>;

/** Valor em centavos (inteiro), para nunca somar dinheiro com ponto flutuante. */
export const costCentsSchema = z
  .number({ error: 'Informe um valor válido.' })
  .int('Informe um valor válido.')
  .min(0, 'O valor não pode ser negativo.')
  .max(1_000_000_000, 'Valor alto demais.');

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

export type MemberRole = 'owner' | 'editor' | 'viewer';

export interface PropertySummary {
  id: string;
  name: string;
  kind: PropertyKind;
  city: string | null;
  state: string | null;
  builtYear: number | null;
  handoverDate: IsoDate | null;
  features: string[];
  role: MemberRole;
  /** Pessoas com acesso, contando o proprietário. */
  memberCount: number;
  createdAt: string;
  stats: { total: number; overdue: number; dueSoon: number; nextDueDate: IsoDate | null };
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
  active: boolean;
  status: TaskStatus;
}

export interface TaskCompletion {
  id: string;
  doneOn: IsoDate;
  notes: string | null;
  createdAt: string;
  createdByName: string | null;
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

export type NotificationKind = 'due_soon' | 'overdue' | 'warranty_expiring' | 'document_expiring' | 'document_expired';

export interface AppNotification {
  id: string;
  kind: NotificationKind;
  /** O assunto do aviso: uma tarefa, um equipamento, um serviço com garantia ou um documento. */
  taskId: string | null;
  equipmentId: string | null;
  recordId: string | null;
  documentId: string | null;
  propertyId: string;
  title: string;
  propertyName: string;
  dueDate: IsoDate;
  readAt: string | null;
  createdAt: string;
}
