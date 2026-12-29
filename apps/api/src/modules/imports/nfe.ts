import { XMLParser } from 'fast-xml-parser';
import {
  emptyRowData,
  parseBrDate,
  serviceCategoryFromText,
  type Category,
  type ImportIssue,
  type ImportRowData,
  type ImportRowSource,
  type ImportTarget,
  type IsoDate,
} from '@zelo/shared';

/**
 * Nota fiscal eletrônica (NF-e, modelo 55, e NFC-e, modelo 65), no XML que a loja envia ou
 * que se baixa na Sefaz. A nota inteira vira um lançamento (gasto ou serviço, conforme o que
 * foi comprado) e cada aparelho que vale como equipamento vira uma linha de equipamento.
 * Do destinatário (CPF, endereço) nada é guardado.
 */

export interface ParsedInvoice {
  number: string | null;
  issuer: string | null;
  key: string | null;
  totalCents: number | null;
  issuedOn: IsoDate | null;
  /** Autorizada pela Sefaz (cStat 100 ou 150). null quando o XML não traz o protocolo. */
  authorized: boolean | null;
  items: InvoiceItem[];
}

export interface InvoiceItem {
  n: number;
  description: string;
  ncm: string;
  quantity: number;
  unit: string;
  unitCents: number;
  totalCents: number;
}

export interface ProposedRow {
  target: ImportTarget;
  include: boolean;
  data: ImportRowData;
  source: ImportRowSource;
  notices: ImportIssue[];
  /** Só nas sugestões da IA. */
  confidence?: Partial<Record<keyof ImportRowData, number>>;
}

export class InvoiceError extends Error {}

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@',
  removeNSPrefix: true,
  // Nada de entidades: o XML de uma nota não precisa delas, e assim não há expansão maliciosa.
  processEntities: false,
  parseTagValue: false,
  trimValues: true,
  isArray: (name) => name === 'det',
});

const text = (v: unknown): string | null => {
  if (v === undefined || v === null) return null;
  if (typeof v === 'object') return text((v as Record<string, unknown>)['#text']);
  const s = String(v).trim();
  return s || null;
};
const cents = (v: unknown) => {
  const s = text(v);
  if (!s || !/^\d+(\.\d+)?$/.test(s)) return null;
  return Math.round(Number(s) * 100);
};

export function parseInvoiceXml(xml: string): ParsedInvoice {
  if (/<!DOCTYPE|<!ENTITY/i.test(xml)) throw new InvoiceError('Este XML tem declarações que uma nota fiscal não usa.');
  if (/<(CompNfse|Nfse|NFSe|DPS)\b/.test(xml) && !/<infNFe\b/.test(xml)) {
    throw new InvoiceError('Esta é uma nota de serviço (NFS-e). Por enquanto, o Zelo lê só NF-e e NFC-e. Use uma planilha ou cadastre à mão.');
  }
  let doc: Record<string, unknown>;
  try {
    doc = parser.parse(xml) as Record<string, unknown>;
  } catch {
    throw new InvoiceError('Não deu para ler o XML. Confira se o arquivo é a nota completa.');
  }
  const proc = (doc.nfeProc ?? doc) as Record<string, unknown>;
  const nfe = proc.NFe as Record<string, unknown> | undefined;
  const inf = nfe?.infNFe as Record<string, unknown> | undefined;
  if (!inf) throw new InvoiceError('Este XML não é uma NF-e. Envie o arquivo da nota fiscal eletrônica (o XML que a loja manda).');

  const ide = (inf.ide ?? {}) as Record<string, unknown>;
  const emit = (inf.emit ?? {}) as Record<string, unknown>;
  const total = ((inf.total as Record<string, unknown> | undefined)?.ICMSTot ?? {}) as Record<string, unknown>;
  const prot = ((proc.protNFe as Record<string, unknown> | undefined)?.infProt ?? null) as Record<string, unknown> | null;
  const idKey = text(inf['@Id'])?.replace(/^NFe/, '') ?? null;
  const key = text(prot?.chNFe) ?? (idKey && /^\d{44}$/.test(idKey) ? idKey : null);
  const status = text(prot?.cStat);

  const items: InvoiceItem[] = ((inf.det as Record<string, unknown>[] | undefined) ?? []).map((det, i) => {
    const prod = (det.prod ?? {}) as Record<string, unknown>;
    return {
      n: Number(text(det['@nItem'])) || i + 1,
      description: text(prod.xProd) ?? 'Item sem descrição',
      ncm: text(prod.NCM) ?? '',
      quantity: Number(text(prod.qCom) ?? '1') || 1,
      unit: text(prod.uCom) ?? 'UN',
      unitCents: cents(prod.vUnCom) ?? 0,
      totalCents: cents(prod.vProd) ?? 0,
    };
  });
  if (!items.length) throw new InvoiceError('A nota não tem itens.');

  return {
    number: text(ide.nNF),
    issuer: text(emit.xFant) ?? text(emit.xNome),
    key,
    totalCents: cents(total.vNF) ?? items.reduce((s, i) => s + i.totalCents, 0),
    issuedOn: parseBrDate(text(ide.dhEmi) ?? text(ide.dEmi)),
    authorized: status === null ? null : status === '100' || status === '150',
    items,
  };
}

/** Aparelhos que valem como equipamento do imóvel, pela posição do NCM (4 dígitos). */
const EQUIPMENT_NCM: Record<string, Category> = {
  '8413': 'hydraulic', // bombas
  '8414': 'climate', // ventiladores, coifas e exaustores
  '8415': 'climate', // ar-condicionado
  '8418': 'other', // refrigeradores
  '8419': 'gas', // aquecedores de passagem e boilers
  '8421': 'hydraulic', // filtros e purificadores de água
  '8422': 'other', // lava-louças
  '8450': 'other', // lavadoras
  '8451': 'other', // secadoras
  '8479': 'security', // motores de portão e outros aparelhos
  '8504': 'electrical', // inversores e nobreaks
  '8516': 'climate', // aquecedores elétricos, chuveiros, fornos
  '8517': 'security', // interfones e videoporteiros
  '8525': 'security', // câmeras
  '8531': 'security', // alarmes
  '8537': 'electrical', // quadros de distribuição
  '8541': 'electrical', // painéis solares
};
/** Abaixo disso, é peça ou acessório, não um equipamento para acompanhar. */
const EQUIPMENT_MIN_CENTS = 15000;

/** Material de obra e manutenção: entra como serviço no Histórico (é onde o Zelo conta manutenção). */
const MATERIAL_CHAPTERS = new Set(['25', '32', '38', '39', '44', '68', '69', '70', '72', '73', '74', '76', '83']);
const MATERIAL_HEADINGS = new Set(['8481', '8536', '8538', '8539', '8544', '9405']);
const FURNISHING_CHAPTERS = new Set(['94']);
const FURNISHING_HEADINGS = new Set(['8418', '8422', '8450', '8451', '8508', '8509', '8516', '8528']);

type Kind = 'equipment' | 'material' | 'furnishing' | 'other';
function kindOf(item: InvoiceItem): Kind {
  const heading = item.ncm.slice(0, 4);
  const chapter = item.ncm.slice(0, 2);
  if (heading in EQUIPMENT_NCM && item.unitCents >= EQUIPMENT_MIN_CENTS) return 'equipment';
  if (MATERIAL_HEADINGS.has(heading) || (MATERIAL_CHAPTERS.has(chapter) && heading !== '9405')) return 'material';
  if (FURNISHING_HEADINGS.has(heading) || (FURNISHING_CHAPTERS.has(chapter) && heading !== '9405')) return 'furnishing';
  return 'other';
}

const BRANDS = [
  'LG', 'Samsung', 'Midea', 'Elgin', 'Gree', 'Consul', 'Brastemp', 'Electrolux', 'Philco', 'Springer', 'Carrier', 'Daikin', 'Fujitsu',
  'Lorenzetti', 'Rinnai', 'Komeco', 'Bosch', 'Tramontina', 'Fischer', 'Hydra', 'Intelbras', 'PPA', 'Garen', 'Rossi', 'Everest',
  'Mondial', 'Britânia', 'Esmaltec', 'Panasonic', 'Philips', 'Schneider', 'Steck', 'WEG', 'Fortlev', 'Tigre', 'Deca', 'Docol',
];
function brandOf(description: string): string | null {
  return BRANDS.find((b) => new RegExp(`(^|[^\\p{L}])${b}([^\\p{L}]|$)`, 'iu').test(description)) ?? null;
}

/** "AR CONDICIONADO SPLIT LG 12000 BTUS" → "Ar condicionado split LG 12000 btus" (siglas ficam). */
const STOPWORDS = new Set(['a', 'o', 'as', 'os', 'e', 'de', 'da', 'do', 'das', 'dos', 'em', 'com', 'para', 'p/', 'c/', 'sem', 'por']);
const ACRONYMS = new Set(['PVC', 'CPVC', 'PPR', 'PEX', 'LED', 'USB', 'BTU', 'BTUS', 'TV', 'WIFI', 'DR', 'DPS', 'GLP', 'ABNT', 'MDF', 'PU', 'PET']);
const fit = (out: string, max: number) => (out.length > max ? `${out.slice(0, max - 1).trimEnd()}…` : out);
const cap = (w: string) => w.charAt(0).toLocaleUpperCase('pt-BR') + w.slice(1);

/**
 * Nome de produto da nota (tudo em maiúsculas) em letra normal: "AR CONDICIONADO SPLIT LG
 * 12000 BTUS" → "Ar condicionado split LG 12000 BTUS". Ficam como vieram as siglas conhecidas,
 * as marcas e os códigos de modelo (o que tem número e as letras grudadas nele).
 */
export function tidyName(s: string, max = 80): string {
  const brands = new Map(BRANDS.map((b) => [b.toUpperCase(), b]));
  const words = s.replace(/\s+/g, ' ').trim().split(' ');
  const hasDigit = (w: string | undefined) => Boolean(w && /\d/.test(w));
  const out = words.map((w, i) => {
    const upper = w.toUpperCase();
    if (brands.has(upper)) return brands.get(upper)!;
    if (ACRONYMS.has(upper) || hasDigit(w)) return w;
    const lower = w.toLocaleLowerCase('pt-BR');
    if (i > 0 && STOPWORDS.has(lower)) return lower;
    // Código de modelo: letras curtas ao lado de um número ("REU 1802 FEH").
    if (i > 0 && w.length <= 4 && /^[A-Z]+$/.test(w) && (hasDigit(words[i - 1]) || hasDigit(words[i + 1]))) return w;
    return i === 0 ? cap(lower) : lower;
  });
  return fit(out.join(' '), max);
}

/** Nome de empresa: sem "LTDA", "ME" e afins, com as palavras em maiúscula inicial. */
export function tidyCompany(s: string, max = 60): string {
  const brands = new Map(BRANDS.map((b) => [b.toUpperCase(), b]));
  const words = s
    .replace(/\s+/g, ' ')
    .replace(/\s*[-–]?\s*\b(LTDA|ME|EPP|EIRELI|MEI|S\.?\/?A\.?)\.?$/i, '')
    .trim()
    .split(' ');
  const out = words.map((w, i) => {
    const upper = w.toUpperCase();
    if (brands.has(upper)) return brands.get(upper)!;
    if (hasDigitOrSymbol(w) || ACRONYMS.has(upper)) return w;
    const lower = w.toLocaleLowerCase('pt-BR');
    return i > 0 && STOPWORDS.has(lower) ? lower : cap(lower);
  });
  return fit(out.join(' '), max);
}
const hasDigitOrSymbol = (w: string) => /[\d&]/.test(w) && w.length > 1;

const money = (c: number) => (c / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });

/** As linhas que a nota propõe: o lançamento da compra e os equipamentos. */
export function rowsFromInvoice(inv: ParsedInvoice): ProposedRow[] {
  const issuer = inv.issuer ? tidyCompany(inv.issuer) : 'loja';
  const kinds = inv.items.map((i) => ({ item: i, kind: kindOf(i) }));
  const value = (k: Kind) => kinds.filter((x) => x.kind === k).reduce((s, x) => s + x.item.totalCents, 0);
  const materials = value('material');
  const goods = value('furnishing') + value('equipment');
  const label = `NF-e${inv.number ? ` nº ${inv.number}` : ''}`;
  const itemList = inv.items.map((i) => `${i.quantity % 1 === 0 ? i.quantity : i.quantity.toFixed(2)}× ${tidyName(i.description, 60)}`).join('; ');
  const rows: ProposedRow[] = [];

  const purchase: ImportRowData = {
    ...emptyRowData(),
    date: inv.issuedOn,
    amountCents: inv.totalCents,
    providerName: issuer,
    paid: true,
  };
  const notices: ImportIssue[] = [];
  let target: ImportTarget;
  if (materials > 0 && materials >= goods) {
    // Material comprado para conserto ou obra: no Zelo, isso é manutenção e entra pelo Histórico.
    target = 'record';
    purchase.title = `Compra de material em ${issuer}`.slice(0, 120);
    purchase.category = serviceCategoryFromText(inv.items.map((i) => i.description).join(' '));
    purchase.notes = `${label}. Itens: ${itemList}`.slice(0, 4000);
    notices.push({
      level: 'warning',
      field: null,
      message: 'Material de obra ou manutenção entra como serviço no Histórico, para o gasto não ser contado duas vezes. Ajuste a descrição com o que foi feito.',
    });
  } else {
    target = 'expense';
    purchase.title = `Compra em ${issuer}`.slice(0, 80);
    purchase.category = goods > 0 ? 'furnishing' : 'other';
    purchase.notes = `${label}. Itens: ${itemList}`.slice(0, 500);
    if (goods === 0) notices.push({ level: 'warning', field: 'category', message: 'Não reconhecemos o que foi comprado: confira a categoria.' });
  }
  if (inv.authorized === false) notices.push({ level: 'warning', field: null, message: 'A nota não aparece como autorizada pela Sefaz. Confira se não foi cancelada.' });
  rows.push({
    target,
    include: true,
    data: purchase,
    source: {
      label: `${label} · total`,
      raw: {
        Emitente: inv.issuer ?? '',
        Número: inv.number ?? '',
        Emissão: inv.issuedOn ?? '',
        Total: inv.totalCents !== null ? money(inv.totalCents) : '',
        Chave: inv.key ?? '',
      },
    },
    notices,
  });

  for (const { item } of kinds.filter((x) => x.kind === 'equipment')) {
    const copies = Math.min(Math.max(1, Math.round(item.quantity)), 5);
    for (let c = 0; c < copies; c++) {
      rows.push({
        target: 'equipment',
        include: true,
        data: {
          ...emptyRowData(),
          title: tidyName(item.description),
          date: inv.issuedOn,
          category: EQUIPMENT_NCM[item.ncm.slice(0, 4)] ?? 'other',
          brand: brandOf(item.description),
          providerName: issuer,
          notes: `Comprado em ${issuer} (${label}, item ${item.n}, ${money(item.unitCents)}).`,
        },
        source: {
          label: `${label} · item ${item.n}${copies > 1 ? ` (${c + 1} de ${copies})` : ''}`,
          raw: {
            Descrição: item.description,
            NCM: item.ncm,
            Quantidade: `${item.quantity} ${item.unit}`,
            'Valor unitário': money(item.unitCents),
          },
        },
        notices: [
          { level: 'warning', field: 'warrantyUntil', message: 'A garantia do fabricante não vem na nota: confira no manual e preencha.' },
        ],
      });
    }
  }
  return rows;
}
