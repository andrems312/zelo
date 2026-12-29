import { describe, expect, it } from 'vitest';
import {
  detectCsvMapping,
  emptyRowData,
  financeCategoryFromText,
  looksLikeHeader,
  parseBrDate,
  parseBrMoney,
  parseCsv,
  retargetRowData,
  serviceCategoryFromText,
  validateImportRow,
} from './imports';

describe('importação: leitura de planilhas', () => {
  it('descobre o separador e respeita aspas, quebras de linha e aspas dobradas', () => {
    expect(parseCsv('Data;Descrição;Valor\r\n05/03/2026;"Conserto; pia";"R$ 1.234,56"\r\n')).toEqual([
      ['Data', 'Descrição', 'Valor'],
      ['05/03/2026', 'Conserto; pia', 'R$ 1.234,56'],
    ]);
    expect(parseCsv('a,b\n"linha\ncom quebra","diz ""oi"""\n\n')).toEqual([
      ['a', 'b'],
      ['linha\ncom quebra', 'diz "oi"'],
    ]);
    expect(parseCsv('a\tb\n1\t2')).toEqual([
      ['a', 'b'],
      ['1', '2'],
    ]);
  });

  it('valores e datas no jeito brasileiro (e nos outros que aparecem em exportações)', () => {
    expect(parseBrMoney('R$ 1.234,56')).toBe(123456);
    expect(parseBrMoney('1234,5')).toBe(123450);
    expect(parseBrMoney('1.234')).toBe(123400);
    expect(parseBrMoney('12.50')).toBe(1250);
    expect(parseBrMoney('1,234.56')).toBe(123456);
    expect(parseBrMoney('-15,00')).toBe(-1500);
    expect(parseBrMoney('(15,00)')).toBe(-1500);
    expect(parseBrMoney('abc')).toBeNull();
    expect(parseBrMoney('')).toBeNull();
    expect(parseBrDate('05/03/2026')).toBe('2026-03-05');
    expect(parseBrDate('5/3/26')).toBe('2026-03-05');
    expect(parseBrDate('2026-03-05T10:30:00-03:00')).toBe('2026-03-05');
    expect(parseBrDate('31/02/2026')).toBeNull();
    expect(parseBrDate('março')).toBeNull();
  });

  it('reconhece as colunas pelo nome, inclusive as da planilha que o próprio Zelo exporta', () => {
    const zelo = ['Data', 'Descrição', 'Origem', 'Categoria', 'Área do serviço', 'Prestador', 'Valor (R$)', 'Situação', 'Tipo', 'Garantia até', 'Selo nº'];
    expect(detectCsvMapping(zelo)).toMatchObject({ date: 0, title: 1, origin: 2, category: 3, serviceArea: 4, provider: 5, amount: 6, status: 7, kind: 8, warranty: 9 });
    expect(detectCsvMapping(['Histórico', 'Pago em', 'Total', 'Fornecedor'])).toMatchObject({ title: 0, date: 1, amount: 2, provider: 3, category: null });
    expect(looksLikeHeader(['Data', 'Valor'])).toBe(true);
    expect(looksLikeHeader(['05/03/2026', 'Luz', '120,00'])).toBe(false);
  });

  it('categoria pelo texto: contas viram gasto; conserto e reforma vão para o Histórico', () => {
    expect(financeCategoryFromText('Condomínio março')).toBe('condo');
    expect(financeCategoryFromText('Conta de luz Enel')).toBe('utilities');
    expect(financeCategoryFromText('IPTU 2026 parcela 3')).toBe('tax');
    expect(financeCategoryFromText('Água, luz, gás e internet')).toBe('utilities');
    expect(financeCategoryFromText('Conserto do vazamento da pia')).toBe('maintenance');
    expect(financeCategoryFromText('Reforma da cozinha')).toBe('renovation');
    expect(financeCategoryFromText('Presente')).toBeNull();
    expect(serviceCategoryFromText('Limpeza do ar-condicionado split')).toBe('climate');
    expect(serviceCategoryFromText('Dedetização')).toBe('pests');
    expect(serviceCategoryFromText('Hidráulica')).toBe('hydraulic');
  });
});

describe('importação: validação de uma linha', () => {
  const today = '2026-06-10';
  const row = (over: Partial<ReturnType<typeof emptyRowData>>) => ({ ...emptyRowData(), ...over });

  it('gasto precisa de descrição, data, valor e categoria de conta; pago não fica no futuro', () => {
    const ok = row({ title: 'Condomínio', date: '2026-06-05', amountCents: 80000, category: 'condo' });
    expect(validateImportRow('expense', ok, today)).toEqual([]);
    const msgs = validateImportRow('expense', row({ title: 'x', date: '2026-07-01', category: 'maintenance' }), today).map((i) => i.field);
    expect(msgs).toEqual(['title', 'date', 'amountCents', 'category']);
    // Conta a pagar pode vencer no futuro.
    expect(validateImportRow('expense', { ...ok, paid: false, date: '2026-07-01' }, today)).toEqual([]);
  });

  it('serviço sem valor é aviso, não erro; garantia antes do serviço é erro', () => {
    const issues = validateImportRow('record', row({ title: 'Troca do sifão', date: '2026-06-01', category: 'hydraulic' }), today);
    expect(issues).toEqual([expect.objectContaining({ level: 'warning', field: 'amountCents' })]);
    expect(validateImportRow('record', row({ title: 'Troca', date: '2026-06-01', warrantyUntil: '2026-05-01', amountCents: 1 }), today)).toEqual([
      expect.objectContaining({ level: 'error', field: 'warrantyUntil' }),
    ]);
  });

  it('trocar o destino troca o tipo de categoria', () => {
    const expense = row({ title: 'Conserto do chuveiro', category: 'other' });
    expect(retargetRowData('expense', 'record', expense)).toMatchObject({ category: 'hydraulic' });
    expect(retargetRowData('record', 'expense', row({ title: 'Conta de gás', category: 'gas' }))).toMatchObject({ category: 'utilities', paid: true });
  });
});
