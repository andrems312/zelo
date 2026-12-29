import { z } from 'zod';
import {
  CATEGORIES,
  EXPENSE_CATEGORIES,
  emptyRowData,
  financeCategoryFromText,
  IMPORT_TARGETS,
  parseBrDate,
  RECORD_KINDS,
  serviceCategoryFromText,
  type ImportIssue,
  type ImportRowData,
  type ImportTarget,
  type RecordKind,
} from '@zelo/shared';
import type { ProposedRow } from '../imports/nfe';

/**
 * Tarefa "campos do documento": de uma nota, recibo ou cupom (foto ou PDF), tirar o que vira
 * gasto, serviço ou equipamento, sempre com o trecho de onde saiu cada informação. As
 * instruções têm versão: mudar o texto é mudar a versão, e a avaliação compara as duas.
 */
export const DOCUMENT_TASK = 'document_fields';
export const DOCUMENT_PROMPT_VERSION = 'v1';

const text = (max: number) => z.string().max(max).nullable().optional();

const suggestionSchema = z.object({
  target: z.enum(Object.keys(IMPORT_TARGETS) as [ImportTarget, ...ImportTarget[]]),
  fields: z.object({
    title: text(200),
    date: text(30),
    amountCents: z.number().int().min(0).max(1_000_000_000).nullable().optional(),
    category: text(40),
    providerName: text(120),
    kind: text(40),
    warrantyUntil: text(30),
    brand: text(120),
    model: text(120),
    serialNumber: text(120),
    notes: text(2000),
  }),
  confidence: z.record(z.string(), z.number().min(0).max(1)).optional(),
  evidence: z
    .array(z.object({ field: z.string().max(40).nullable().optional(), quote: z.string().min(1).max(500), page: z.number().int().min(1).nullable().optional() }))
    .max(20)
    .default([]),
});

export const documentOutputSchema = z.object({
  documentKind: z.enum(['invoice', 'receipt', 'warranty', 'other']).optional(),
  suggestions: z.array(suggestionSchema).max(20),
});
export type DocumentOutput = z.infer<typeof documentOutputSchema>;

export const documentOutputJsonSchema = z.toJSONSchema(documentOutputSchema) as Record<string, unknown>;

export const DOCUMENT_INSTRUCTIONS = `Você ajuda a registrar a manutenção de um imóvel residencial no Brasil.
Leia o documento (nota fiscal, cupom, recibo ou certificado de garantia) e proponha o que deve entrar no imóvel:
- "expense": conta ou compra que não é serviço (condomínio, IPTU, conta de consumo, móvel, eletrodoméstico).
- "record": serviço feito no imóvel (conserto, manutenção, instalação, reforma) ou material comprado para isso.
- "equipment": aparelho que fica no imóvel e pede manutenção (ar-condicionado, aquecedor, bomba, purificador).
Regras:
- Use só o que está escrito no documento. Não invente valores, datas, marcas nem números de série.
- Campo que não aparece fica null. Valores em centavos (R$ 1.234,56 = 123456). Datas em AAAA-MM-DD.
- Para cada campo preenchido, dê em "evidence" o trecho exato do documento (até 300 caracteres) e a página.
- "confidence" de 0 a 1 por campo: abaixo de 0.6 quando a leitura for duvidosa (foto borrada, letra à mão).
- Não copie dados pessoais do comprador (CPF, endereço, telefone) para nenhum campo.
- category: para expense, uma de ${EXPENSE_CATEGORIES.join(', ')}; para record e equipment, uma de ${Object.keys(CATEGORIES).join(', ')}.
- kind (só record): uma de ${Object.keys(RECORD_KINDS).join(', ')}.
Responda só no formato pedido.`;

const fold = (s: string) =>
  s
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();

/** O trecho citado aparece mesmo no texto do documento? null quando o Zelo não tem o texto. */
export function quoteFound(documentText: string | null, quote: string): boolean | null {
  if (documentText === null) return null;
  return fold(documentText).includes(fold(quote));
}

const FIELD_LABEL: Partial<Record<keyof ImportRowData, string>> = {
  title: 'a descrição',
  date: 'a data',
  amountCents: 'o valor',
  category: 'a categoria',
  providerName: 'a loja ou o prestador',
  warrantyUntil: 'a garantia',
  brand: 'a marca',
  model: 'o modelo',
  serialNumber: 'o número de série',
  notes: 'as observações',
};
/** Sem o artigo, para rótulo de trecho ("valor: TOTAL R$ 389,90"). */
const bare = (field: string) => (FIELD_LABEL[field as keyof ImportRowData] ?? field).replace(/^(a|o|as) /, '');

/**
 * Converte a saída (já validada) em linhas de revisão. Nada aqui é aceito de olhos fechados:
 * categoria fora da lista vira vazia, data ilegível vira vazia, e campo com confiança baixa
 * ou sem trecho de origem ganha aviso.
 */
export function rowsFromDocumentOutput(output: DocumentOutput, documentText: string | null, sourceLabel: string): ProposedRow[] {
  return output.suggestions.map((s, i) => {
    const f = s.fields;
    const notices: ImportIssue[] = [];
    const data: ImportRowData = {
      ...emptyRowData(),
      title: f.title?.trim() || null,
      date: f.date ? parseBrDate(f.date) : null,
      amountCents: f.amountCents ?? null,
      providerName: f.providerName?.trim() || null,
      warrantyUntil: f.warrantyUntil ? parseBrDate(f.warrantyUntil) : null,
      brand: f.brand?.trim() || null,
      model: f.model?.trim() || null,
      serialNumber: f.serialNumber?.trim() || null,
      notes: f.notes?.trim() || null,
      paid: true,
    };
    const validCategory = s.target === 'expense' ? (EXPENSE_CATEGORIES as readonly string[]).includes(f.category ?? '') : (f.category ?? '') in CATEGORIES;
    // Sem categoria, a mesma adivinhação da planilha: pelo texto, senão "Outros".
    // Categoria inventada: "Outros", com aviso para escolher.
    const guess = f.category ? null : s.target === 'expense' ? financeCategoryFromText(f.title ?? '') : serviceCategoryFromText(f.title ?? '');
    data.category = validCategory
      ? f.category!
      : s.target === 'expense'
        ? guess && guess !== 'maintenance' && guess !== 'renovation'
          ? guess
          : 'other'
        : (guess ?? 'other');
    if (f.category && !validCategory) notices.push({ level: 'warning', field: 'category', message: 'A categoria sugerida não existe no Zelo: escolha uma.' });
    if (s.target === 'record' && f.kind && f.kind in RECORD_KINDS) data.kind = f.kind as RecordKind;
    if (f.date && !data.date) notices.push({ level: 'warning', field: 'date', message: `A data lida ("${f.date}") não é válida.` });

    const confidence: Partial<Record<keyof ImportRowData, number>> = {};
    for (const [key, value] of Object.entries(s.confidence ?? {})) {
      if (key in data) confidence[key as keyof ImportRowData] = value;
    }
    for (const [key, value] of Object.entries(confidence) as [keyof ImportRowData, number][]) {
      if (value < 0.6 && data[key] !== null) {
        notices.push({ level: 'warning', field: key, message: `Leitura duvidosa: confira ${FIELD_LABEL[key] ?? key} no documento.` });
      }
    }
    const first = s.evidence[0];
    const verified = first ? quoteFound(documentText, first.quote) : null;
    if (!first) notices.push({ level: 'warning', field: null, message: 'A IA não indicou de onde tirou os dados: confira com atenção.' });
    else if (verified === false) notices.push({ level: 'warning', field: null, message: 'O trecho citado não foi encontrado no documento: confira com atenção.' });

    return {
      target: s.target,
      include: true,
      data,
      source: {
        label: `${sourceLabel}${output.suggestions.length > 1 ? ` · sugestão ${i + 1}` : ''}`,
        raw: Object.fromEntries(s.evidence.slice(0, 8).map((e, j) => [e.field ? bare(e.field) : `Trecho ${j + 1}`, e.quote])),
        quote: first?.quote ?? null,
        page: first?.page ?? null,
        quoteVerified: verified,
      },
      notices,
      confidence,
    } satisfies ProposedRow & { confidence: Partial<Record<keyof ImportRowData, number>> };
  });
}
