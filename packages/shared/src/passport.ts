import type { PropertyKind } from './catalog';
import type { DocumentType } from './documents';
import type { PropertyIdentity } from './properties';

/**
 * Completude do passaporte do imóvel: quanto da história e da papelada já está guardado.
 *
 * É diferente de "em dia" (o plano de manutenção): um imóvel recém-cadastrado tem o plano
 * 100% em dia só porque nada venceu ainda, mas o passaporte dele está quase vazio.
 */

/** Onde a pessoa resolve cada item (abas da tela do imóvel). */
export type PassportTarget = 'sobre' | 'documentos' | 'equipamentos' | 'historico';

export interface PassportItem {
  key: string;
  label: string;
  /** 0 a 1: meio ponto quando existe, mas falta o arquivo; frações para equipamentos e serviços. */
  score: number;
  /** O que falta, em uma frase curta; null quando o item está completo. */
  missing: string | null;
  target: PassportTarget;
  /**
   * Se dá para completar agora na aba indicada. Não dá quando o que falta é comprovante de
   * serviço já selado: o selo fecha o registro, e um arquivo novo mudaria o que foi selado.
   */
  actionable: boolean;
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
};

export interface PassportInput {
  kind: PropertyKind;
  identity: Pick<PropertyIdentity, 'street' | 'postalCode' | 'privateAreaM2' | 'registryNumber' | 'registryOffice'>;
  /** Documentos não arquivados, com quantos arquivos cada um tem. */
  documents: { type: string; files: number }[];
  /** Equipamentos em uso e quantos deles têm nota fiscal, manual ou outro arquivo. */
  equipment: { active: number; withFiles: number };
  /**
   * Serviços registrados (não anulados), quantos têm comprovante e, dos que não têm,
   * quantos já foram selados (e por isso não aceitam mais arquivos).
   */
  records: { total: number; withFiles: number; sealedWithoutFiles?: number };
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
    actionable: true,
  });

  const registryHave = [id.registryNumber, id.registryOffice].filter(filled).length;
  items.push({
    key: 'registry_data',
    label: 'Matrícula e cartório',
    score: fraction(registryHave, 2),
    missing: registryHave === 2 ? null : 'Informe o número da matrícula e o cartório.',
    target: 'sobre',
    actionable: true,
  });

  for (const doc of ESSENTIAL_DOCUMENTS[input.kind]) {
    const matches = input.documents.filter((d) => (doc.types as string[]).includes(d.type));
    const withFile = matches.some((d) => d.files > 0);
    items.push({
      key: `doc_${doc.key}`,
      label: doc.label,
      score: withFile ? 1 : matches.length ? 0.5 : 0,
      missing: withFile ? null : matches.length ? 'Falta anexar o arquivo.' : 'Ainda não guardado.',
      target: 'documentos',
      actionable: true,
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
    actionable: true,
  });

  const rec = input.records;
  const withoutFiles = Math.max(0, rec.total - rec.withFiles);
  const sealedWithout = Math.min(withoutFiles, rec.sealedWithoutFiles ?? 0);
  const openWithout = withoutFiles - sealedWithout;
  items.push({
    key: 'records',
    label: 'Serviços com comprovante',
    score: fraction(rec.withFiles, rec.total),
    missing:
      rec.total === 0
        ? 'Registre os serviços já feitos no imóvel.'
        : withoutFiles === 0
          ? null
          : openWithout === 0
            ? `${plural(withoutFiles, 'serviço já selado', 'serviços já selados')} sem comprovante. Nos próximos, anexe a nota ou o recibo ao registrar.`
            : sealedWithout === 0
              ? `${plural(withoutFiles, 'serviço', 'serviços')} sem comprovante.`
              : `${plural(withoutFiles, 'serviço', 'serviços')} sem comprovante; ${openWithout === 1 ? '1 ainda aceita' : `${openWithout} ainda aceitam`} o arquivo.`,
    target: 'historico',
    // Com serviços sem selo e sem arquivo, dá para anexar; ou, sem nenhum serviço, registrar.
    actionable: rec.total === 0 || openWithout > 0,
  });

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
