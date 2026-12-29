import type { Category, PropertyKind } from './catalog';
import { addMonths, type IsoDate } from './dates';
import type { DocumentType } from './documents';
import type { PropertyIdentity } from './properties';

/**
 * Completude do passaporte do imóvel: quanto da história e da papelada já está guardado.
 *
 * É diferente de "em dia" (o plano de manutenção): um imóvel recém-cadastrado tem o plano
 * 100% em dia só porque nada venceu ainda, mas o passaporte dele está quase vazio.
 */

/** Onde a pessoa resolve cada item (abas da tela do imóvel). */
export type PassportTarget =
  | 'sobre'
  | 'documentos'
  | 'equipamentos'
  | 'historico'
  | 'ambientes'
  | 'seguros'
  | 'reformas'
  | 'vistorias';

/** Blocos em que o passaporte se divide na tela e no dossiê. */
export type PassportGroup = 'identity' | 'documents' | 'history' | 'care';
export const PASSPORT_GROUPS: Record<PassportGroup, string> = {
  identity: 'Identificação',
  documents: 'Documentos',
  history: 'História do imóvel',
  care: 'Cuidados em dia',
};

/**
 * Reformas que mexem em estrutura, elétrica, hidráulica ou gás pedem responsável técnico com
 * ART ou RRT (NBR 16280). Pintura, piso e marcenaria, não: essas não contam no passaporte.
 */
export const TECHNICAL_RENOVATION_CATEGORIES: readonly Category[] = ['structure', 'electrical', 'hydraulic', 'gas'];

/** Vistoria mais antiga que isso deixa de contar como recente. */
export const PASSPORT_INSPECTION_MONTHS = 24;
/** Dados conferidos pelo proprietário valem por um ano. */
export const PASSPORT_CONFIRMATION_MONTHS = 12;

export interface PassportItem {
  key: string;
  label: string;
  /** 0 a 1: meio ponto quando existe, mas falta o arquivo; frações para equipamentos e serviços. */
  score: number;
  /** O que falta, em uma frase curta; null quando o item está completo. */
  missing: string | null;
  target: PassportTarget;
  group: PassportGroup;
}

export interface PassportSummary {
  percent: number;
  items: PassportItem[];
}

/** Um documento essencial; mais de um tipo vale quando um substitui o outro. */
export interface EssentialDocument {
  key: string;
  label: string;
  types: DocumentType[];
}

/** Documentos que todo imóvel do tipo deveria ter guardados. */
export const ESSENTIAL_DOCUMENTS: Record<PropertyKind, EssentialDocument[]> = {
  house: [
    { key: 'registry', label: 'Matrícula ou escritura', types: ['registry', 'deed'] },
    { key: 'occupancy', label: 'Habite-se', types: ['occupancy'] },
    { key: 'floor_plan', label: 'Planta ou projeto', types: ['floor_plan'] },
  ],
  apartment: [
    { key: 'registry', label: 'Matrícula ou escritura', types: ['registry', 'deed'] },
    { key: 'owner_manual', label: 'Manual do proprietário', types: ['owner_manual'] },
    { key: 'condominium', label: 'Convenção do condomínio', types: ['condominium'] },
  ],
  building: [
    { key: 'condominium', label: 'Convenção do condomínio', types: ['condominium'] },
    { key: 'owner_manual', label: 'Manual de uso e manutenção do edifício', types: ['owner_manual'] },
    { key: 'fire_certificate', label: 'AVCB ou CLCB', types: ['fire_certificate'] },
  ],
};

export interface PassportInput {
  kind: PropertyKind;
  identity: Pick<PropertyIdentity, 'street' | 'postalCode' | 'privateAreaM2' | 'registryNumber' | 'registryOffice'>;
  /** Documentos não arquivados, com quantos arquivos cada um tem. */
  documents: { type: string; files: number }[];
  /** Equipamentos em uso e quantos deles têm nota fiscal, manual ou outro arquivo. */
  equipment: { active: number; withFiles: number };
  /** Serviços registrados (não anulados) e quantos têm comprovante. */
  records: { total: number; withFiles: number };
  /**
   * Os itens abaixo são opcionais: ausentes (o papel não vê aquela parte do imóvel, ou um
   * cálculo antigo), o item simplesmente não entra na conta.
   */
  today?: IsoDate;
  rooms?: number;
  /** Fim da apólice que vale hoje (null se nenhuma vale) e se existe alguma guardada. */
  insurance?: { activeUntil: IsoDate | null; any: boolean };
  /** Reformas técnicas em obra ou concluídas, e quantas têm o número da ART ou RRT. */
  renovations?: { technical: number; withArt: number };
  /** Dia da vistoria ou inspeção finalizada mais recente. */
  inspections?: { lastOn: IsoDate | null };
  /** Quando o proprietário confirmou que os dados do imóvel estão certos (ISO 8601). */
  dataConfirmedOn?: IsoDate | null;
}

const filled = (v: unknown) => v !== null && v !== undefined && v !== '';

function fraction(have: number, of: number) {
  return of === 0 ? 0 : Math.min(1, have / of);
}

function plural(n: number, one: string, many: string) {
  return `${n} ${n === 1 ? one : many}`;
}

export function passportScore(input: PassportInput): PassportSummary {
  const id = input.identity;
  const items: PassportItem[] = [];

  const addressFields = [id.street, id.postalCode, id.privateAreaM2];
  const addressHave = addressFields.filter(filled).length;
  items.push({
    key: 'address',
    label: 'Endereço, CEP e área',
    score: fraction(addressHave, addressFields.length),
    missing: addressHave === addressFields.length ? null : 'Complete endereço, CEP e área privativa.',
    target: 'sobre',
    group: 'identity',
  });

  const registryHave = [id.registryNumber, id.registryOffice].filter(filled).length;
  items.push({
    key: 'registry_data',
    label: 'Matrícula e cartório',
    score: fraction(registryHave, 2),
    missing: registryHave === 2 ? null : 'Informe o número da matrícula e o cartório.',
    target: 'sobre',
    group: 'identity',
  });

  if (input.dataConfirmedOn !== undefined && input.today) {
    const on = input.dataConfirmedOn;
    const fresh = on !== null && on >= addMonths(input.today, -PASSPORT_CONFIRMATION_MONTHS);
    items.push({
      key: 'data_confirmed',
      label: input.kind === 'building' ? 'Dados conferidos pelo síndico' : 'Dados conferidos pelo proprietário',
      score: fresh ? 1 : on ? 0.5 : 0,
      missing: fresh ? null : on ? 'Conferidos há mais de um ano: confira de novo.' : 'Confira os dados do imóvel e confirme.',
      target: 'sobre',
      group: 'identity',
    });
  }

  if (input.rooms !== undefined) {
    items.push({
      key: 'rooms',
      label: input.kind === 'building' ? 'Áreas comuns cadastradas' : 'Ambientes cadastrados',
      score: input.rooms > 0 ? 1 : 0,
      missing: input.rooms > 0 ? null : 'Cadastre os ambientes: sala, cozinha, banheiros…',
      target: 'ambientes',
      group: 'identity',
    });
  }

  for (const doc of ESSENTIAL_DOCUMENTS[input.kind]) {
    const matches = input.documents.filter((d) => (doc.types as string[]).includes(d.type));
    const withFile = matches.some((d) => d.files > 0);
    items.push({
      key: `doc_${doc.key}`,
      label: doc.label,
      score: withFile ? 1 : matches.length ? 0.5 : 0,
      missing: withFile ? null : matches.length ? 'Falta anexar o arquivo.' : 'Ainda não guardado.',
      target: 'documentos',
      group: 'documents',
    });
  }

  const eq = input.equipment;
  items.push({
    key: 'equipment',
    label: 'Equipamentos com nota ou manual',
    score: fraction(eq.withFiles, eq.active),
    missing:
      eq.active === 0
        ? 'Cadastre os principais equipamentos do imóvel.'
        : eq.withFiles >= eq.active
          ? null
          : `${plural(eq.active - eq.withFiles, 'equipamento', 'equipamentos')} sem arquivo.`,
    target: 'equipamentos',
    group: 'history',
  });

  const rec = input.records;
  items.push({
    key: 'records',
    label: 'Serviços com comprovante',
    score: fraction(rec.withFiles, rec.total),
    missing:
      rec.total === 0
        ? 'Registre os serviços já feitos no imóvel.'
        : rec.withFiles >= rec.total
          ? null
          : `${plural(rec.total - rec.withFiles, 'serviço', 'serviços')} sem comprovante.`,
    target: 'historico',
    group: 'history',
  });

  // Sem reforma técnica, não há o que cobrar: o item não aparece.
  const ren = input.renovations;
  if (ren && ren.technical > 0) {
    const without = ren.technical - ren.withArt;
    items.push({
      key: 'renovations_art',
      label: 'Reformas técnicas com ART ou RRT',
      score: fraction(ren.withArt, ren.technical),
      missing: without <= 0 ? null : `${plural(without, 'reforma sem o número', 'reformas sem o número')} da ART ou RRT.`,
      target: 'reformas',
      group: 'history',
    });
  }

  if (input.insurance) {
    const ins = input.insurance;
    items.push({
      key: 'insurance',
      label: 'Seguro vigente',
      score: ins.activeUntil ? 1 : ins.any ? 0.5 : 0,
      missing: ins.activeUntil ? null : ins.any ? 'O seguro venceu: guarde a apólice renovada.' : 'Guarde a apólice do seguro do imóvel.',
      target: 'seguros',
      group: 'care',
    });
  }

  if (input.inspections && input.today) {
    const last = input.inspections.lastOn;
    const recent = last !== null && last >= addMonths(input.today, -PASSPORT_INSPECTION_MONTHS);
    items.push({
      key: 'inspection',
      label: 'Vistoria nos últimos 2 anos',
      score: recent ? 1 : last ? 0.5 : 0,
      missing: recent ? null : last ? 'A última vistoria tem mais de 2 anos.' : 'Faça uma vistoria e finalize no Zelo.',
      target: 'vistorias',
      group: 'care',
    });
  }

  const sum = items.reduce((s, i) => s + i.score, 0);
  return { percent: Math.round((sum / items.length) * 100), items };
}

/**
 * "Em dia": tarefas do plano que não estão atrasadas. Só tem sentido com histórico: sem
 * nenhum serviço registrado, 100% "em dia" diria que o imóvel está cuidado sem prova disso.
 */
export function upToDatePercent(stats: { total: number; overdue: number; records: number }): number | null {
  if (stats.total === 0 || stats.records === 0) return null;
  return Math.round(((stats.total - stats.overdue) / stats.total) * 100);
}
