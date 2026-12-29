import { z } from 'zod';
import { CATEGORIES, type Category } from './catalog';
import { isIsoDate, type IsoDate } from './dates';
import { EXPENSE_CATEGORIES, FINANCE_CATEGORIES, type ExpenseCategory } from './finance';
import { categoryForItem } from './inspections';
import { RECORD_KINDS, type RecordKind } from './records';

/**
 * Importação: planilhas (CSV) e notas fiscais eletrônicas (XML) viram um lote em revisão.
 * Nada entra no imóvel antes de a pessoa conferir linha a linha e confirmar. A leitura por IA
 * (quando houver um provedor) usa o mesmo lote e a mesma tela: a sugestão nunca vai direto.
 */

export const IMPORT_SOURCES = { csv: 'Planilha (CSV)', nfe: 'Nota fiscal eletrônica (XML)', ai: 'Leitura por IA' } as const;
export type ImportSource = keyof typeof IMPORT_SOURCES;

export const IMPORT_TARGETS = { expense: 'Gasto', record: 'Serviço', equipment: 'Equipamento' } as const;
export type ImportTarget = keyof typeof IMPORT_TARGETS;

/** De onde veio o dado de um gasto, serviço ou equipamento. */
export const DATA_ORIGINS = { manual: 'Cadastrado à mão', import: 'Importado', ai_confirmed: 'Sugerido pela IA e conferido' } as const;
export type DataOrigin = keyof typeof DATA_ORIGINS;

export const IMPORT_STATUSES = { processing: 'Lendo', review: 'Em revisão', done: 'Importado', failed: 'Não deu para ler', undone: 'Desfeito' } as const;
export type ImportStatus = keyof typeof IMPORT_STATUSES;

export const MAX_IMPORT_BYTES = 2 * 1024 * 1024;
export const MAX_IMPORT_ROWS = 500;
/** Por quanto tempo uma importação pode ser desfeita (o que já foi selado ou usado fica). */
export const IMPORT_UNDO_HOURS = 48;

/** Campos que uma linha propõe. Quais valem depende do destino (gasto, serviço ou equipamento). */
export interface ImportRowData {
  /** Descrição do gasto ou do serviço; nome do equipamento. */
  title: string | null;
  /** Pagamento ou vencimento (gasto), dia do serviço, compra ou instalação (equipamento). */
  date: IsoDate | null;
  amountCents: number | null;
  /** Categoria do financeiro (gasto) ou área do serviço (serviço e equipamento). */
  category: string | null;
  /** Gasto: já foi pago? */
  paid: boolean;
  providerName: string | null;
  kind: RecordKind | null;
  warrantyUntil: IsoDate | null;
  brand: string | null;
  model: string | null;
  serialNumber: string | null;
  notes: string | null;
}

export const emptyRowData = (): ImportRowData => ({
  title: null,
  date: null,
  amountCents: null,
  category: null,
  paid: true,
  providerName: null,
  kind: null,
  warrantyUntil: null,
  brand: null,
  model: null,
  serialNumber: null,
  notes: null,
});

export interface ImportIssue {
  level: 'error' | 'warning';
  field: keyof ImportRowData | null;
  message: string;
}

/** De onde a linha saiu: a linha da planilha, o item da nota ou o trecho do documento. */
export interface ImportRowSource {
  label: string;
  /** Células originais (CSV) ou campos da nota, para conferir. */
  raw: Record<string, string>;
  /** Planilha: as células na ordem, para refazer a leitura quando o mapeamento muda. */
  cells?: string[];
  /** Trecho do documento que justifica a sugestão (IA), com a página quando houver. */
  quote?: string | null;
  page?: number | null;
  /** O trecho foi encontrado no texto do documento (conferido no servidor). */
  quoteVerified?: boolean | null;
}

export type ImportRowStatus = 'pending' | 'created' | 'failed' | 'undone';

export interface ImportRow {
  id: string;
  position: number;
  target: ImportTarget;
  include: boolean;
  data: ImportRowData;
  source: ImportRowSource;
  /** Confiança da IA por campo (0 a 1). Vazio nas importações sem IA. */
  confidence: Partial<Record<keyof ImportRowData, number>>;
  issues: ImportIssue[];
  status: ImportRowStatus;
  createdId: string | null;
  error: string | null;
}

/** Como as colunas da planilha viraram campos. */
export const CSV_FIELDS = {
  date: 'Data',
  title: 'Descrição',
  amount: 'Valor',
  category: 'Categoria',
  serviceArea: 'Área do serviço',
  provider: 'Prestador ou loja',
  kind: 'Tipo',
  status: 'Situação',
  origin: 'Origem',
  warranty: 'Garantia até',
  notes: 'Observações',
} as const;
export type CsvField = keyof typeof CSV_FIELDS;
/** Campo → índice da coluna (null: não veio na planilha). */
export type CsvMapping = Partial<Record<CsvField, number | null>>;

export interface ImportBatch {
  id: string;
  propertyId: string;
  source: ImportSource;
  status: ImportStatus;
  filename: string;
  /** Destino padrão escolhido ao enviar (planilha de gastos ou de serviços). */
  defaultTarget: ImportTarget;
  /** Só nas planilhas: os cabeçalhos e o mapeamento usado (dá para trocar). */
  csv: { headers: string[]; mapping: CsvMapping } | null;
  /** Nota fiscal: número, emitente e chave de acesso. */
  invoice: { number: string | null; issuer: string | null; key: string | null; totalCents: number | null; issuedOn: IsoDate | null } | null;
  /** Leitura por IA: provedor, modelo e o documento lido. */
  ai: { provider: string; model: string; documentId: string | null; documentTitle: string | null } | null;
  error: string | null;
  createdAt: string;
  finishedAt: string | null;
  undoableUntil: string | null;
  counts: { total: number; included: number; errors: number; warnings: number; created: number };
  rows: ImportRow[];
}

export interface ImportBatchSummary extends Omit<ImportBatch, 'rows' | 'csv'> {}

export const updateImportRowInput = z.object({
  include: z.boolean().optional(),
  target: z.enum(Object.keys(IMPORT_TARGETS) as [ImportTarget, ...ImportTarget[]]).optional(),
  data: z
    .object({
      title: z.string().max(200).nullable(),
      date: z.string().max(10).nullable(),
      amountCents: z.number().int().min(0).max(1_000_000_000).nullable(),
      category: z.string().max(40).nullable(),
      paid: z.boolean(),
      providerName: z.string().max(120).nullable(),
      kind: z.enum(Object.keys(RECORD_KINDS) as [RecordKind, ...RecordKind[]]).nullable(),
      warrantyUntil: z.string().max(10).nullable(),
      brand: z.string().max(120).nullable(),
      model: z.string().max(120).nullable(),
      serialNumber: z.string().max(120).nullable(),
      notes: z.string().max(4000).nullable(),
    })
    .partial()
    .optional(),
});
export type UpdateImportRowInput = z.input<typeof updateImportRowInput>;

export const csvMappingInput = z.object({
  mapping: z.partialRecord(z.enum(Object.keys(CSV_FIELDS) as [CsvField, ...CsvField[]]), z.number().int().min(0).max(200).nullable()),
});

// ---------------------------------------------------------------------------
// Leitura de planilhas
// ---------------------------------------------------------------------------

/** CSV no formato RFC 4180, com o separador descoberto pela primeira linha (; , ou tabulação). */
export function parseCsv(text: string): string[][] {
  const firstLine = text.split(/\r?\n/, 1)[0] ?? '';
  const count = (ch: string) => firstLine.split('"').filter((_, i) => i % 2 === 0).join('').split(ch).length - 1;
  const sep = [';', ',', '\t'].reduce((best, ch) => (count(ch) > count(best) ? ch : best), ';');

  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i++;
        } else quoted = false;
      } else cell += ch;
    } else if (ch === '"' && cell === '') quoted = true;
    else if (ch === sep) {
      row.push(cell);
      cell = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else cell += ch;
  }
  if (cell !== '' || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows.map((r) => r.map((c) => c.trim())).filter((r) => r.some((c) => c !== ''));
}

const fold = (s: string) =>
  s
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

/** Nomes de coluna que cada campo reconhece (sem acento, minúsculas). O primeiro que bater vence. */
const COLUMN_SYNONYMS: Record<CsvField, RegExp> = {
  date: /^(data|dia|date|data do servico|data do pagamento|pagamento|pago em|vencimento|data de vencimento|data da compra|quando)$/,
  title: /^(descricao|historico|titulo|item|servico|o que foi feito|lancamento|despesa|nome|description)$/,
  amount: /^(valor|valor r|valor rs|total|preco|custo|quantia|amount|valor pago)$/,
  category: /^(categoria|grupo|classificacao|category)$/,
  serviceArea: /^(area do servico|area|especialidade)$/,
  provider: /^(prestador|fornecedor|loja|empresa|quem fez|profissional|estabelecimento)$/,
  kind: /^(tipo|tipo de servico|natureza)$/,
  status: /^(situacao|status|pago)$/,
  origin: /^(origem)$/,
  warranty: /^(garantia|garantia ate|fim da garantia)$/,
  notes: /^(observacao|observacoes|obs|notas|detalhes|comentario)$/,
};

export function detectCsvMapping(headers: string[]): CsvMapping {
  const mapping: CsvMapping = {};
  const used = new Set<number>();
  for (const field of Object.keys(COLUMN_SYNONYMS) as CsvField[]) {
    const index = headers.findIndex((h, i) => !used.has(i) && COLUMN_SYNONYMS[field].test(fold(h)));
    mapping[field] = index >= 0 ? index : null;
    if (index >= 0) used.add(index);
  }
  return mapping;
}

/** A primeira linha é cabeçalho quando nenhuma célula dela parece valor ou data. */
export function looksLikeHeader(row: string[]): boolean {
  return row.every((c) => parseBrMoney(c) === null && parseBrDate(c) === null);
}

/** "R$ 1.234,56", "1234,56", "1,234.56", "1234.56" → centavos. Negativos voltam negativos. */
export function parseBrMoney(value: string | null | undefined): number | null {
  if (!value) return null;
  let s = value.replace(/\s|R\$|BRL/gi, '');
  let negative = false;
  if (/^\(.*\)$/.test(s)) {
    negative = true;
    s = s.slice(1, -1);
  }
  if (s.startsWith('-')) {
    negative = true;
    s = s.slice(1);
  }
  if (!/^[0-9.,]+$/.test(s) || !/[0-9]/.test(s)) return null;
  const lastComma = s.lastIndexOf(',');
  const lastDot = s.lastIndexOf('.');
  let normalized: string;
  if (lastComma > lastDot) normalized = s.replace(/\./g, '').replace(',', '.');
  else if (lastDot > lastComma) {
    // "1.234" sozinho é mil e duzentos (padrão brasileiro); "12.50" é doze e cinquenta.
    const decimals = s.length - lastDot - 1;
    normalized = lastComma === -1 && decimals === 3 ? s.replace(/\./g, '') : s.replace(/,/g, '');
  } else normalized = s;
  if (!/^\d+(\.\d{1,2})?$/.test(normalized)) return null;
  const cents = Math.round(Number(normalized) * 100);
  return Number.isFinite(cents) ? (negative ? -cents : cents) : null;
}

/** "05/03/2026", "5/3/26", "2026-03-05", "05-03-2026", "2026-03-05T10:00:00-03:00" → ISO. */
export function parseBrDate(value: string | null | undefined): IsoDate | null {
  if (!value) return null;
  const s = value.trim();
  let m = s.match(/^(\d{4})-(\d{2})-(\d{2})(?:[T\s].*)?$/);
  let iso: string | null = null;
  if (m) iso = `${m[1]}-${m[2]}-${m[3]}`;
  else if ((m = s.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2}|\d{4})$/))) {
    const year = m[3]!.length === 2 ? `20${m[3]}` : m[3]!;
    iso = `${year}-${m[2]!.padStart(2, '0')}-${m[1]!.padStart(2, '0')}`;
  }
  return iso && isIsoDate(iso) ? iso : null;
}

// ---------------------------------------------------------------------------
// Categorias pelo texto
// ---------------------------------------------------------------------------

/** O que, no financeiro, é serviço: entra pelo Histórico (sem contar o dinheiro duas vezes). */
const SERVICE_HINT =
  /conserto|reparo|manuten|troca d|instala[cç]|encanador|eletricista|pintor|pedreiro|vazamento|desentup|dedetiz|revis[aã]o|limpeza de (caixa|calha|ar)|higieniza/i;
const RENOVATION_HINT = /reforma|\bobra\b|amplia[cç]/i;

const FINANCE_HINTS: [RegExp, ExpenseCategory][] = [
  [/condom[ií]nio|taxa condominial|fundo de reserva/i, 'condo'],
  [/iptu|imposto|tributo|itbi|laud[eê]mio|taxa de lixo|tlp\b/i, 'tax'],
  [/seguro|ap[oó]lice|pr[eê]mio do seguro/i, 'insurance'],
  [/\bluz\b|energia|enel|cemig|light\b|copel|celesc|coelba|[aá]gua|sabesp|cedae|copasa|esgoto|g[aá]s|comg[aá]s|internet|telefone|vivo|claro|\btim\b|\boi\b|\bnet\b|fibra/i, 'utilities'],
  [/limpeza|diarista|faxina|lavanderia|porteiro|zelador/i, 'household'],
  [/m[oó]ve(l|is)|sof[aá]|colch[aã]o|\bcama\b|geladeira|refrigerador|fog[aã]o|cooktop|eletrodom|televis|\btv\b|micro-?ondas|lavadora|m[aá]quina de lavar|lava-?lou[cç]a|ventilador|cortina/i, 'furnishing'],
];

/** Categoria do financeiro pelo texto, ou o rótulo exato (como o Zelo exporta). */
export function financeCategoryFromText(text: string): ExpenseCategory | 'maintenance' | 'renovation' | null {
  const byLabel = (Object.entries(FINANCE_CATEGORIES) as [string, string][]).find(([, label]) => fold(label) === fold(text));
  if (byLabel) return byLabel[0] as ExpenseCategory | 'maintenance' | 'renovation';
  if (EXPENSE_CATEGORIES.includes(fold(text) as ExpenseCategory)) return fold(text) as ExpenseCategory;
  if (RENOVATION_HINT.test(text)) return 'renovation';
  if (SERVICE_HINT.test(text) || /manuten/i.test(text)) return 'maintenance';
  return FINANCE_HINTS.find(([re]) => re.test(text))?.[1] ?? null;
}

/** Área do serviço pelo texto, ou o rótulo exato. */
export function serviceCategoryFromText(text: string): Category {
  const byLabel = (Object.entries(CATEGORIES) as [Category, string][]).find(([, label]) => fold(label) === fold(text));
  return byLabel ? byLabel[0] : categoryForItem(text);
}

/** O texto descreve um serviço (conserto, instalação, reforma) e não uma conta. */
export function looksLikeService(text: string): boolean {
  return SERVICE_HINT.test(text) || RENOVATION_HINT.test(text);
}

// ---------------------------------------------------------------------------
// Validação de uma linha (a mesma na API e na tela)
// ---------------------------------------------------------------------------

const LIMITS = { expense: 80, record: 120, equipment: 80 } as const;
const MIN_TITLE = { expense: 2, record: 3, equipment: 2 } as const;

export function validateImportRow(target: ImportTarget, d: ImportRowData, today: IsoDate): ImportIssue[] {
  const issues: ImportIssue[] = [];
  const error = (field: keyof ImportRowData | null, message: string) => issues.push({ level: 'error', field, message });
  const warn = (field: keyof ImportRowData | null, message: string) => issues.push({ level: 'warning', field, message });

  const title = d.title?.trim() ?? '';
  if (title.length < MIN_TITLE[target]) error('title', target === 'equipment' ? 'Dê um nome ao equipamento.' : 'Falta a descrição.');
  else if (title.length > LIMITS[target]) error('title', `Use no máximo ${LIMITS[target]} caracteres.`);

  if (d.date !== null && !isIsoDate(d.date)) error('date', 'Data inválida.');
  if (d.warrantyUntil !== null && !isIsoDate(d.warrantyUntil)) error('warrantyUntil', 'Data da garantia inválida.');

  if (target === 'expense') {
    if (!d.date) error('date', 'Falta a data.');
    else if (d.paid && d.date > today) error('date', 'Um gasto pago não pode ter data no futuro.');
    if (!d.amountCents || d.amountCents <= 0) error('amountCents', 'Falta o valor.');
    if (!d.category || !(EXPENSE_CATEGORIES as readonly string[]).includes(d.category)) {
      if (d.category === 'maintenance' || d.category === 'renovation') {
        error('category', 'Manutenção e reforma entram como serviço no Histórico. Troque o destino para Serviço.');
      } else error('category', 'Escolha a categoria.');
    }
  } else {
    if (d.category !== null && !(d.category in CATEGORIES)) error('category', 'Escolha a área do serviço.');
    if (target === 'record') {
      if (!d.date) error('date', 'Falta a data do serviço.');
      else if (d.date > today) error('date', 'O serviço não pode ter data no futuro.');
      if (d.warrantyUntil && d.date && d.warrantyUntil < d.date) error('warrantyUntil', 'A garantia termina antes do serviço.');
      if (d.amountCents === null) warn('amountCents', 'Sem valor: o serviço entra no histórico, mas não no financeiro.');
    } else {
      if (d.date && d.date > today) error('date', 'A data de instalação não pode estar no futuro.');
      if (d.warrantyUntil && d.date && d.warrantyUntil < d.date) error('warrantyUntil', 'A garantia termina antes da instalação.');
      if ((d.brand?.length ?? 0) > 60) error('brand', 'Marca longa demais.');
      if ((d.model?.length ?? 0) > 80) error('model', 'Modelo longo demais.');
      if ((d.serialNumber?.length ?? 0) > 80) error('serialNumber', 'Número de série longo demais.');
    }
  }
  if ((d.notes?.length ?? 0) > (target === 'expense' ? 500 : target === 'record' ? 4000 : 2000)) error('notes', 'Observação longa demais.');
  return issues;
}

/** Ao trocar o destino, a categoria passa a ser a do outro lado (financeiro × área do serviço). */
export function retargetRowData(from: ImportTarget, to: ImportTarget, d: ImportRowData): ImportRowData {
  if (from === to) return d;
  const text = [d.title, d.notes].filter(Boolean).join(' ');
  if (to === 'expense') {
    const guess = financeCategoryFromText(text);
    return { ...d, category: guess && guess !== 'maintenance' && guess !== 'renovation' ? guess : 'other', paid: true };
  }
  const area = from === 'expense' ? serviceCategoryFromText(text) : ((d.category as Category | null) ?? serviceCategoryFromText(text));
  return { ...d, category: area, kind: to === 'record' ? (d.kind ?? (RENOVATION_HINT.test(text) ? 'renovation' : null)) : null };
}
