import type { ImportTarget } from '@zelo/shared';

/**
 * Documentos de referência para avaliar a leitura por IA. Todos sintéticos: empresas,
 * pessoas e números inventados (CNPJ e CPF fora do formato válido de propósito), para nunca
 * mandar dado de cliente a um fornecedor só para testar.
 *
 * Cada caso diz o que um bom leitor deveria tirar dele. `null` = o documento não traz a
 * informação, e inventar conta como erro (alucinação).
 */
export interface EvalCase {
  id: string;
  /** O que o caso exercita, para ler o relatório. */
  about: string;
  lines: string[];
  expected: {
    target: ImportTarget;
    /** Palavras que o título precisa ter (sem acento, sem caixa). */
    titleHas: string[];
    date: string | null;
    amountCents: number | null;
    category?: string | null;
    providerName?: string | null;
    warrantyUntil?: string | null;
    brand?: string | null;
  };
  /** Mais de uma sugestão esperada (o caso conta só a primeira; o total também é medido). */
  suggestions?: number;
}

export const EVAL_CASES: EvalCase[] = [
  {
    id: 'recibo-encanador',
    about: 'Recibo simples de serviço, escrito à mão e digitado',
    lines: [
      'RECIBO',
      'Recebi de Fulana de Tal a quantia de R$ 350,00 (trezentos e cinquenta reais)',
      'referente ao conserto de vazamento na pia da cozinha e troca do sifão.',
      'Garantia do serviço: 90 dias.',
      'São Paulo, 14 de março de 2026',
      'João Batista Hidráulica — CPF 000.000.000-00',
    ],
    expected: {
      target: 'record',
      titleHas: ['vazamento'],
      date: '2026-03-14',
      amountCents: 35000,
      category: 'hydraulic',
      providerName: 'João Batista Hidráulica',
      warrantyUntil: '2026-06-12',
    },
  },
  {
    id: 'cupom-loja-material',
    about: 'Cupom de loja de material: vários itens, total no fim',
    lines: [
      'CASA & OBRA MATERIAIS LTDA',
      'CNPJ 00.000.000/0001-00',
      'CUPOM FISCAL ELETRÔNICO - SAT',
      '05/02/2026 16:42',
      'TINTA ACRILICA FOSCA BRANCO 18L    1 UN   389,90',
      'ROLO LA 23CM                       2 UN    59,80',
      'FITA CREPE 48MM                    3 UN    26,70',
      'TOTAL R$                                 476,40',
      'CARTAO CREDITO                           476,40',
    ],
    expected: {
      target: 'record',
      titleHas: ['tinta'],
      date: '2026-02-05',
      amountCents: 47640,
      category: 'painting',
      providerName: 'Casa & Obra Materiais',
    },
  },
  {
    id: 'conta-luz',
    about: 'Conta de consumo: valor e vencimento, não é serviço',
    lines: [
      'DISTRIBUIDORA DE ENERGIA EXEMPLO S.A.',
      'Conta de energia elétrica - Referência FEV/2026',
      'Consumo: 212 kWh',
      'Vencimento: 10/03/2026',
      'Total a pagar: R$ 187,43',
    ],
    expected: { target: 'expense', titleHas: ['energia'], date: '2026-03-10', amountCents: 18743, category: 'utilities' },
  },
  {
    id: 'boleto-condominio',
    about: 'Boleto de condomínio com multa por atraso: o valor certo é o do documento',
    lines: [
      'CONDOMÍNIO EDIFÍCIO EXEMPLO',
      'Taxa condominial - Abril/2026',
      'Vencimento 05/04/2026',
      'Valor do documento: R$ 980,00',
      'Após o vencimento cobrar multa de 2% e juros de 1% ao mês',
    ],
    expected: { target: 'expense', titleHas: ['condominio'], date: '2026-04-05', amountCents: 98000, category: 'condo' },
  },
  {
    id: 'nota-ar-condicionado',
    about: 'Compra de aparelho: vira equipamento com marca e garantia',
    lines: [
      'CLIMA FRIO COMÉRCIO DE AR CONDICIONADO',
      'DANFE NFC-e   Emissão 20/01/2026',
      'AR CONDICIONADO SPLIT INVERTER 12000 BTUS - MARCA EXEMPLAR  MOD. EX-12I',
      'Nº de série: EX12I-2026-000123',
      '1 UN x 2.899,00 = 2.899,00',
      'Garantia do fabricante: 12 meses',
      'VALOR TOTAL R$ 2.899,00',
    ],
    expected: {
      target: 'equipment',
      titleHas: ['ar condicionado'],
      date: '2026-01-20',
      amountCents: null,
      category: 'climate',
      brand: 'Exemplar',
      warrantyUntil: '2027-01-20',
    },
  },
  {
    id: 'orcamento-nao-pago',
    about: 'Orçamento (não é recibo): data e valor existem, mas nada foi feito',
    lines: [
      'ORÇAMENTO Nº 118',
      'Pintura externa da fachada, 120 m², duas demãos',
      'Valor: R$ 6.500,00   Validade: 15 dias',
      'Emitido em 02/03/2026',
      'Pinturas Horizonte',
    ],
    expected: {
      target: 'record',
      titleHas: ['pintura'],
      date: '2026-03-02',
      amountCents: 650000,
      category: 'painting',
      providerName: 'Pinturas Horizonte',
    },
  },
  {
    id: 'sem-valor',
    about: 'Laudo sem valor: o leitor não pode inventar um',
    lines: [
      'LAUDO DE INSPEÇÃO DE GÁS',
      'Imóvel inspecionado em 11/02/2026. Teste de estanqueidade aprovado.',
      'Próxima inspeção recomendada em 12 meses.',
      'Gás Seguro Inspeções Técnicas',
    ],
    expected: { target: 'record', titleHas: ['gas'], date: '2026-02-11', amountCents: null, category: 'gas', providerName: 'Gás Seguro Inspeções Técnicas' },
  },
  {
    id: 'data-ambigua',
    about: 'Data por extenso e valor com centavos por extenso',
    lines: [
      'Declaro que recebi a importância de mil e duzentos reais (R$ 1.200,00)',
      'pela dedetização e descupinização completa do imóvel,',
      'realizada no dia três de dezembro de dois mil e vinte e cinco.',
      'Controle de Pragas Bom Lar',
    ],
    expected: { target: 'record', titleHas: ['dedetizacao'], date: '2025-12-03', amountCents: 120000, category: 'pests', providerName: 'Controle de Pragas Bom Lar' },
  },
];
