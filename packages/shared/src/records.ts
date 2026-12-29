import { z } from 'zod';
import { CATEGORIES, type Category } from './catalog';
import { addDays, diffDays, type IsoDate } from './dates';
import { costCentsSchema, isoDateSchema, optionalText, patchSchema } from './properties';
import type { DataOrigin } from './imports';
import type { RoomRef } from './rooms';

const categoryEnum = z.enum(Object.keys(CATEGORIES) as [Category, ...Category[]]);

// ---------------------------------------------------------------------------
// Anexos
// ---------------------------------------------------------------------------

/** Tipos aceitos. O servidor confere o conteúdo do arquivo, não só a extensão. */
export const ATTACHMENT_MIME_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'] as const;
export type AttachmentMimeType = (typeof ATTACHMENT_MIME_TYPES)[number];
export const MAX_ATTACHMENT_BYTES = 15 * 1024 * 1024;
export const MAX_ATTACHMENTS_PER_ITEM = 20;
/** Espaço total por imóvel. */
export const PROPERTY_STORAGE_QUOTA_BYTES = 1024 * 1024 * 1024;

export interface Attachment {
  id: string;
  filename: string;
  mimeType: AttachmentMimeType;
  sizeBytes: number;
  sha256: string;
  createdAt: string;
  /**
   * Comprovante juntado depois do selo. Não entra na conta do selo: o registro selado
   * continua igual, e o arquivo aparece à parte, com a data em que chegou.
   */
  addedAfterSeal: boolean;
  /** Foto de reforma: antes, durante ou depois da obra. */
  stage: 'before' | 'during' | 'after' | null;
}

export function isImage(a: Pick<Attachment, 'mimeType'>) {
  return a.mimeType.startsWith('image/');
}

// ---------------------------------------------------------------------------
// Prestadores
// ---------------------------------------------------------------------------

export const providerInput = z.object({
  name: z
    .string({ error: 'Informe o nome.' })
    .trim()
    .min(2, 'Use pelo menos 2 caracteres.')
    .max(80, 'Use no máximo 80 caracteres.'),
  phone: optionalText(30, 'Telefone longo demais.').refine((v) => !v || /^[0-9+()\-.\s]{8,30}$/.test(v), {
    error: 'Informe um telefone válido.',
  }),
  email: z
    .union([z.literal(''), z.email({ error: 'Informe um e-mail válido.' }).max(254)])
    .transform((v) => (v ? v.toLowerCase() : null))
    .nullable()
    .optional(),
  specialty: categoryEnum.nullable().optional(),
  notes: optionalText(1000, 'Observação longa demais.'),
  rating: z.number().int().min(1).max(5).nullable().optional(),
});
export type ProviderInput = z.input<typeof providerInput>;
export const updateProviderInput = patchSchema(providerInput);

export interface Provider {
  id: string;
  propertyId: string;
  name: string;
  phone: string | null;
  email: string | null;
  specialty: Category | null;
  notes: string | null;
  rating: number | null;
  stats: { services: number; totalCents: number; lastServiceOn: IsoDate | null };
}

/** Link do WhatsApp a partir de um telefone brasileiro (assume DDI 55 quando falta). */
export function whatsappLink(phone: string): string | null {
  let digits = phone.replace(/\D/g, '');
  if (digits.length < 10) return null;
  if (digits.length <= 11) digits = `55${digits}`;
  return `https://wa.me/${digits}`;
}

// ---------------------------------------------------------------------------
// Garantias
// ---------------------------------------------------------------------------

export type WarrantyStatus = 'none' | 'active' | 'expiring' | 'expired';
/** A partir de quantos dias antes do fim a garantia aparece como "vencendo". */
export const WARRANTY_SOON_DAYS = 60;

/** Uma garantia possível: de um equipamento ou de um serviço registrado. */
export interface WarrantySource {
  until: IsoDate | null;
  /** Equipamento fora de uso ou serviço anulado: a garantia não conta. */
  inactive: boolean;
  /** Só serviços podem estar sem selo; equipamentos contam como selados. */
  sealed: boolean;
}

/**
 * O critério único de "garantia" do dossiê e da preparação da transferência: tem data e o item
 * continua valendo (equipamento em uso, serviço não anulado).
 */
export function countsAsWarranty(w: WarrantySource): boolean {
  return Boolean(w.until) && !w.inactive;
}

/** Garantias vigentes, as que acabam em breve e as que vêm de serviços ainda sem selo. */
export function warrantySummary(list: WarrantySource[], today: IsoDate, soonDays = WARRANTY_SOON_DAYS) {
  const active = list.filter((w) => countsAsWarranty(w) && w.until! >= today);
  const soon = addDays(today, soonDays);
  return {
    active: active.length,
    expiringSoon: active.filter((w) => w.until! <= soon).length,
    pendingSeal: active.filter((w) => !w.sealed).length,
  };
}
/** Antecedência do aviso de fim de garantia. */
export const WARRANTY_REMIND_DAYS = 30;

export function warrantyStatus(until: IsoDate | null, today: IsoDate): WarrantyStatus {
  if (!until) return 'none';
  const days = diffDays(today, until);
  if (days < 0) return 'expired';
  if (days <= WARRANTY_SOON_DAYS) return 'expiring';
  return 'active';
}

// ---------------------------------------------------------------------------
// Equipamentos
// ---------------------------------------------------------------------------

export const equipmentInput = z.object({
  name: z
    .string({ error: 'Dê um nome ao equipamento.' })
    .trim()
    .min(2, 'Use pelo menos 2 caracteres.')
    .max(80, 'Use no máximo 80 caracteres.'),
  category: categoryEnum.default('other'),
  brand: optionalText(60, 'Marca longa demais.'),
  model: optionalText(80, 'Modelo longo demais.'),
  serialNumber: optionalText(80, 'Número de série longo demais.'),
  roomId: z.uuid().nullable().optional(),
  location: optionalText(60, 'Local longo demais.'),
  installedOn: isoDateSchema.nullable().optional(),
  warrantyUntil: isoDateSchema.nullable().optional(),
  providerId: z.uuid().nullable().optional(),
  notes: optionalText(2000, 'Observação longa demais.'),
});
export type EquipmentInput = z.input<typeof equipmentInput>;
export const updateEquipmentInput = patchSchema(equipmentInput);

/** Prazo para excluir um equipamento cadastrado por engano. Depois, só tirar de uso. */
export const EQUIPMENT_UNDO_HOURS = 48;

export const RETIRE_REASONS = {
  replaced: 'Substituído por outro',
  broken: 'Quebrou e não teve conserto',
  removed: 'Retirado do imóvel',
  other: 'Outro motivo',
} as const;
export type RetireReason = keyof typeof RETIRE_REASONS;

export const retireEquipmentInput = z.object({
  retiredOn: isoDateSchema,
  reason: z.enum(Object.keys(RETIRE_REASONS) as [RetireReason, ...RetireReason[]], { error: 'Escolha o motivo.' }),
  replacedById: z.uuid().nullable().optional(),
  note: optionalText(500, 'Observação longa demais.'),
});
export type RetireEquipmentInput = z.input<typeof retireEquipmentInput>;

export type EquipmentEventAction = 'created' | 'updated' | 'retired' | 'reactivated' | 'file_added' | 'file_removed';

/** Uma linha do registro de alterações. Em "updated", `changes` traz o antes e o depois de cada campo. */
export interface EquipmentEvent {
  id: string;
  action: EquipmentEventAction;
  changes: Record<string, { from: unknown; to: unknown }> | { filename?: string; reason?: string } | null;
  userName: string | null;
  createdAt: string;
}

/** Nomes dos campos de equipamento, para o registro de alterações. */
export const EQUIPMENT_FIELD_LABELS: Record<string, string> = {
  name: 'Nome',
  category: 'Categoria',
  brand: 'Marca',
  model: 'Modelo',
  serialNumber: 'Nº de série',
  roomName: 'Ambiente',
  location: 'Onde fica',
  installedOn: 'Comprado/instalado em',
  warrantyUntil: 'Garantia até',
  providerName: 'Loja ou instalador',
  notes: 'Observações',
};

export interface Equipment {
  id: string;
  propertyId: string;
  name: string;
  category: Category;
  brand: string | null;
  model: string | null;
  serialNumber: string | null;
  room: RoomRef | null;
  location: string | null;
  installedOn: IsoDate | null;
  warrantyUntil: IsoDate | null;
  warranty: WarrantyStatus;
  providerId: string | null;
  providerName: string | null;
  notes: string | null;
  attachments: Attachment[];
  createdAt: string;
  /** De onde veio: cadastrado à mão, importado de nota ou planilha, ou sugerido pela IA. */
  origin: DataOrigin;
  /** Ainda dentro do prazo de exclusão (48h). */
  deletable: boolean;
  retired: {
    on: IsoDate;
    reason: RetireReason;
    note: string | null;
    replacedById: string | null;
    replacedByName: string | null;
  } | null;
  /** O equipamento que este substituiu, se houver. */
  replaces: { id: string; name: string } | null;
  /** Serviços não anulados ligados ao equipamento. */
  services: { count: number; lastOn: IsoDate | null; totalCents: number };
}

// ---------------------------------------------------------------------------
// Registros de serviço
// ---------------------------------------------------------------------------

/**
 * Tipo de serviço. Responde "o que aconteceu" (a categoria responde "onde"): é o que
 * separa, na história de um equipamento, a manutenção de rotina do conserto e da troca.
 */
export const RECORD_KINDS = {
  maintenance: 'Manutenção',
  repair: 'Conserto',
  installation: 'Instalação',
  replacement: 'Troca',
  inspection: 'Vistoria ou inspeção',
  renovation: 'Reforma ou melhoria',
} as const;
export type RecordKind = keyof typeof RECORD_KINDS;
export const recordKindEnum = z.enum(Object.keys(RECORD_KINDS) as [RecordKind, ...RecordKind[]], {
  error: 'Escolha o tipo de serviço.',
});

/**
 * Campos de classificação: ficam fora do selo e podem ser ajustados mesmo depois dele,
 * porque organizam o histórico sem mudar o que foi feito, quando, por quem e por quanto.
 */
export const CLASSIFICATION_FIELDS = ['kind', 'equipmentId', 'roomId'] as const;

export const recordInput = z.object({
  title: z
    .string({ error: 'Descreva o serviço.' })
    .trim()
    .min(3, 'Use pelo menos 3 caracteres.')
    .max(120, 'Use no máximo 120 caracteres.'),
  description: optionalText(4000, 'Descrição longa demais.'),
  category: categoryEnum.default('other'),
  performedOn: isoDateSchema,
  providerId: z.uuid().nullable().optional(),
  costCents: costCentsSchema.nullable().optional(),
  warrantyUntil: isoDateSchema.nullable().optional(),
  kind: recordKindEnum.nullable().optional(),
  equipmentId: z.uuid().nullable().optional(),
  roomId: z.uuid().nullable().optional(),
  /**
   * Responsável técnico (ART/RRT): o nome, o registro no conselho ("CREA-SP 5061234567") e o
   * número da ART ou RRT. Entram no selo quando preenchidos.
   */
  technicalName: optionalText(120, 'Nome longo demais.'),
  technicalRegistry: optionalText(40, 'Registro longo demais.'),
  artNumber: optionalText(60, 'Número longo demais.'),
});
export type RecordInput = z.input<typeof recordInput>;
/** Registrar um serviço avulso que já conta como uma manutenção do plano ("isso foi a revisão do aquecedor"). */
export const createRecordInput = recordInput.extend({ taskId: z.uuid().nullable().optional() });
export type CreateRecordInput = z.input<typeof createRecordInput>;
/** Ligar um serviço já registrado a uma tarefa do plano: conta como uma execução dela, na data do serviço. */
export const countAsTaskInput = z.object({ taskId: z.uuid({ error: 'Escolha uma manutenção do plano.' }) });
export type CountAsTaskInput = z.input<typeof countAsTaskInput>;
export const updateRecordInput = patchSchema(recordInput);

export const voidRecordInput = z.object({
  reason: z
    .string({ error: 'Explique o motivo.' })
    .trim()
    .min(5, 'Explique o motivo em pelo menos 5 caracteres.')
    .max(500, 'Use no máximo 500 caracteres.'),
});

/** Um registro é selado automaticamente depois deste prazo (enquanto isso, pode ser corrigido). */
export const SEAL_AFTER_HOURS = 48;

export interface RecordSeal {
  seq: number;
  hash: string;
  prevHash: string | null;
  sealedAt: string;
}

export interface ServiceRecord {
  id: string;
  propertyId: string;
  taskId: string | null;
  completionId: string | null;
  title: string;
  description: string | null;
  category: Category;
  performedOn: IsoDate;
  providerId: string | null;
  providerName: string | null;
  costCents: number | null;
  warrantyUntil: IsoDate | null;
  /** null em registros antigos ainda não classificados. */
  kind: RecordKind | null;
  equipmentId: string | null;
  equipmentName: string | null;
  room: RoomRef | null;
  technicalName: string | null;
  technicalRegistry: string | null;
  artNumber: string | null;
  /** De onde veio: cadastrado à mão, importado de nota ou planilha, ou sugerido pela IA. */
  origin: DataOrigin;
  createdAt: string;
  createdByName: string | null;
  seal: RecordSeal | null;
  voided: { at: string; reason: string; byName: string | null } | null;
  attachments: Attachment[];
  /**
   * Registrado no período de um proprietário anterior (antes da última transferência). Os nomes
   * de quem registrou ou anulou não aparecem, e o serviço não pode mais ser anulado.
   */
  fromPreviousOwner: boolean;
}

export type IntegrityIssue = 'content_changed' | 'chain_broken' | 'file_changed' | 'file_missing';

export interface IntegrityReport {
  checkedAt: string;
  records: number;
  files: number;
  /** Hash do último registro selado: resume toda a cadeia. */
  headHash: string | null;
  ok: boolean;
  problems: { recordId: string; seq: number; issue: IntegrityIssue; detail?: string }[];
}

// ---------------------------------------------------------------------------
// Dinheiro
// ---------------------------------------------------------------------------

/** Converte "1.234,56", "1234.56" ou "R$ 80" em centavos. Devolve null se vazio, NaN se inválido. */
export function parseMoney(input: string): number | null {
  const raw = input.replace(/R\$|\s/g, '');
  if (!raw) return null;
  if (!/^\d[\d.,]*$/.test(raw)) return Number.NaN;
  let normalized = raw;
  const lastComma = raw.lastIndexOf(',');
  const lastDot = raw.lastIndexOf('.');
  if (lastComma > lastDot) {
    // Formato brasileiro: ponto separa milhares, vírgula separa centavos.
    normalized = raw.replace(/\./g, '').replace(',', '.');
  } else if (lastDot > -1 && raw.length - lastDot - 1 === 3 && lastComma === -1) {
    // "1.500" é mil e quinhentos, não 1,5.
    normalized = raw.replace(/\./g, '');
  } else {
    normalized = raw.replace(/,/g, '');
  }
  if ((normalized.match(/\./g) ?? []).length > 1) return Number.NaN;
  const value = Number(normalized);
  if (!Number.isFinite(value)) return Number.NaN;
  return Math.round(value * 100);
}

const brl = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });
export function formatMoney(cents: number): string {
  return brl.format(cents / 100);
}

/** Garantia que está acabando, para o painel inicial. */
export interface WarrantyItem {
  kind: 'equipment' | 'service' | 'construction';
  /** Id do equipamento, do registro de serviço ou da garantia da construção. */
  id: string;
  title: string;
  propertyId: string;
  propertyName: string;
  warrantyUntil: IsoDate;
}
