import {
  emptyRowData,
  financeCategoryFromText,
  looksLikeService,
  parseBrDate,
  parseBrMoney,
  RECORD_KINDS,
  serviceCategoryFromText,
  type CsvField,
  type CsvMapping,
  type ExpenseCategory,
  type ImportIssue,
  type ImportRowData,
  type ImportTarget,
  type RecordKind,
} from '@zelo/shared';
import type { ProposedRow } from './nfe';

/** Texto do arquivo: UTF-8 quando for válido; senão, Windows-1252 (o padrão do Excel no Brasil). */
export function decodeText(bytes: Uint8Array): string {
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    text = new TextDecoder('windows-1252').decode(bytes);
  }
  return text.replace(/^\uFEFF/, '');
}

const fold = (s: string) =>
  s
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();

function kindFrom(text: string, title: string): RecordKind | null {
  const t = fold(text);
  if (/preventiv/.test(t)) return 'maintenance';
  if (/corretiv/.test(t)) return 'repair';
  const byLabel = (Object.entries(RECORD_KINDS) as [RecordKind, string][]).find(([, label]) => fold(label) === t);
  if (byLabel) return byLabel[0];
  if (/reforma|\bobra\b/.test(fold(title))) return 'renovation';
  if (/instala/.test(fold(title))) return 'installation';
  if (/troca/.test(fold(title))) return 'replacement';
  return null;
}

/**
 * Uma linha da planilha vira um gasto ou um serviço. A coluna "Origem" (da planilha que o
 * próprio Zelo exporta) decide o destino; sem ela, vale o que a pessoa escolheu ao enviar,
 * com uma exceção: conserto e reforma nunca viram gasto avulso, porque o Zelo conta
 * manutenção pelos serviços do Histórico (assim nada é somado duas vezes).
 */
export function rowFromCsv(cells: string[], headers: string[], mapping: CsvMapping, defaultTarget: ImportTarget, line: number): ProposedRow {
  const get = (f: CsvField) => {
    const i = mapping[f];
    return i === null || i === undefined ? '' : (cells[i] ?? '').trim();
  };
  const notices: ImportIssue[] = [];
  const data: ImportRowData = emptyRowData();
  const title = get('title');
  const origin = fold(get('origin'));
  let include = true;
  let target: ImportTarget = defaultTarget === 'equipment' ? 'expense' : defaultTarget;

  if (/recebi|aluguel recebido/.test(origin)) {
    include = false;
    notices.push({ level: 'error', field: null, message: 'Recebimentos (aluguel, indenização) não entram por importação: vêm da locação e do seguro.' });
  } else if (/pagamento de reforma/.test(origin)) {
    include = false;
    notices.push({ level: 'error', field: null, message: 'Pagamentos de reforma se lançam dentro da reforma.' });
  } else if (/servico/.test(origin)) target = 'record';
  else if (/despesa|conta/.test(origin)) target = 'expense';

  data.title = title || null;
  data.date = parseBrDate(get('date'));
  if (get('date') && !data.date) notices.push({ level: 'warning', field: 'date', message: `Não entendemos a data "${get('date')}".` });
  const amount = parseBrMoney(get('amount'));
  if (amount !== null && amount < 0) {
    include = false;
    notices.push({ level: 'error', field: 'amountCents', message: 'Valor negativo: parece uma entrada de dinheiro, que não se importa.' });
  } else data.amountCents = amount;
  if (get('amount') && amount === null) notices.push({ level: 'warning', field: 'amountCents', message: `Não entendemos o valor "${get('amount')}".` });

  const categoryText = get('category');
  const financeGuess = financeCategoryFromText(categoryText) ?? financeCategoryFromText(title);
  if (target === 'expense' && (financeGuess === 'maintenance' || financeGuess === 'renovation' || (!categoryText && looksLikeService(title)))) {
    target = 'record';
    notices.push({
      level: 'warning',
      field: null,
      message: 'Parece um serviço (conserto, manutenção ou reforma): vai para o Histórico, que é por onde o Zelo conta esse gasto.',
    });
  }

  if (target === 'expense') {
    data.category = (financeGuess ?? 'other') as ExpenseCategory;
    // A categoria adivinhada aparece na linha; aviso só quando nem deu para adivinhar.
    if (!financeGuess) notices.push({ level: 'warning', field: 'category', message: 'Sem categoria: ficou em Outros.' });
    data.paid = !/a pagar|atrasad|pendente|em aberto|^nao$|^n$/.test(fold(get('status')));
    data.notes = get('notes') || null;
  } else {
    const area = get('serviceArea') || (financeCategoryFromText(categoryText) ? '' : categoryText);
    data.category = serviceCategoryFromText(area || title);
    data.kind = kindFrom(get('kind'), title) ?? (financeGuess === 'renovation' ? 'renovation' : null);
    data.providerName = get('provider') || null;
    data.warrantyUntil = parseBrDate(get('warranty'));
    data.notes = get('notes') || null;
  }
  if (target === 'expense' && get('provider')) data.notes = [data.notes, `Pago a ${get('provider')}`].filter(Boolean).join('. ');

  const raw: Record<string, string> = {};
  headers.forEach((h, i) => {
    if (cells[i]) raw[h || `Coluna ${i + 1}`] = cells[i]!;
  });
  return { target, include, data, source: { label: `Linha ${line}`, raw, cells }, notices };
}

/**
 * Planilha sem cabeçalho (ou sem as colunas principais): adivinha pelo conteúdo. A coluna em
 * que quase tudo é data vira a data; quase tudo valor, o valor; o texto mais longo, a descrição.
 */
export function guessMappingByContent(rows: string[][], mapping: CsvMapping): CsvMapping {
  const sample = rows.slice(0, 30);
  const width = Math.max(0, ...sample.map((r) => r.length));
  const used = new Set(Object.values(mapping).filter((v): v is number => typeof v === 'number'));
  const share = (i: number, test: (c: string) => boolean) => sample.filter((r) => r[i] && test(r[i]!)).length / Math.max(1, sample.filter((r) => r[i]).length);
  const pick = (test: (c: string) => boolean) => {
    for (let i = 0; i < width; i++) if (!used.has(i) && share(i, test) >= 0.8) return (used.add(i), i);
    return null;
  };
  const next = { ...mapping };
  if (next.date === null || next.date === undefined) next.date = pick((c) => parseBrDate(c) !== null);
  if (next.amount === null || next.amount === undefined) next.amount = pick((c) => parseBrMoney(c) !== null);
  if (next.title === null || next.title === undefined) {
    let best: number | null = null;
    let bestLen = 0;
    for (let i = 0; i < width; i++) {
      if (used.has(i)) continue;
      const len = sample.reduce((s, r) => s + (r[i]?.length ?? 0), 0);
      if (len > bestLen) [best, bestLen] = [i, len];
    }
    next.title = best;
  }
  return next;
}
