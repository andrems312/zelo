import { CONSTRUCTION_SYSTEMS, formatWarrantyMonths, type ConstructionSystem } from '@zelo/shared';
import { photosLeftOutNote, type PhotosLeftOut } from '../../lib/photos-left-out';
import PDFDocument from 'pdfkit';
import QRCode from 'qrcode';
import {
  addDays,
  CATEGORIES,
  HEALTH_AREA_LABELS,
  HEALTH_LEVELS,
  MEETING_KINDS,
  DOCUMENT_TYPES,
  ESSENTIAL_DOCUMENTS,
  FEATURES,
  ISSUE_STATUSES,
  documentValidity,
  formatAddress,
  formatDossierCode,
  formatInterval,
  formatMoney,
  PROPERTY_KIND_LABEL,
  RECORD_KINDS,
  RETIRE_REASONS,
  countsAsWarranty,
  CONDO_APPROVALS,
  inspectionTitle,
  PASSPORT_GROUPS,
  POLICY_KINDS,
  RENOVATION_STATUSES,
  responsibilityLabel,
  RISK_LEVELS,
  roomKindNote,
  taskStatus,
  type PassportSummary,
  TECHNICAL_RENOVATION_CATEGORIES,
  type Category,
  type DossierManifest,
  type IsoDate,
  type PropertyIdentity,
  type RecordKind,
  type RetireReason,
} from '@zelo/shared';
import type { EquipmentRow, MaintenanceTaskRow, Property, ServiceRecordRow } from '../../db/schema';

export interface DossierData {
  code: string;
  createdAt: Date;
  generatedByName: string;
  verifyUrl: string;
  property: Property;
  today: IsoDate;
  tasks: MaintenanceTaskRow[];
  /** Registros selados, em ordem de selo. */
  records: (ServiceRecordRow & {
    attachmentCount: number;
    /** Nomes dos comprovantes, fotos e notas do serviço. */
    attachmentNames: string[];
    equipmentName: string | null;
    /** A solicitação que terminou neste serviço, se houver. */
    requestTitle: string | null;
  })[];
  unsealedCount: number;
  equipment: EquipmentRow[];
  photos: { data: Buffer; caption: string }[];
  /** Fotos dos serviços que não entraram, e por quê (avisado no PDF). */
  photosLeftOut: PhotosLeftOut;
  maxPhotos: number;
  includeCosts: boolean;
  headHash: string | null;
  /** A fotografia da emissão: documentos, passagens de dono e, se pedida, a identificação. */
  manifest: DossierManifest;
  manifestHash: string;
  /** Até quando o código funciona; null = sem prazo. */
  expiresAt: Date;
  /** Orçamento aprovado de cada solicitação; vazio quando os valores não foram liberados. */
  approvedQuotes: Map<string, { amountCents: number; providerName: string | null }>;
  /** Quem tem o link pode abrir os arquivos na página de verificação. */
  allowFiles: boolean;
  /** O passaporte do imóvel na emissão (o que já está guardado e o que falta). */
  passport: PassportSummary | null;
  /** Orçamento e total pago de cada reforma; vazio quando os valores não foram liberados. */
  renovationCosts: Map<string, { budgetCents: number | null; paidCents: number }>;
}

/** Os tipos de serviço que mudam o imóvel: o que um comprador mais quer saber. */
export const INTERVENTION_KINDS: readonly RecordKind[] = ['renovation', 'installation', 'replacement'];

const fmtNumber = (n: number) => n.toLocaleString('pt-BR', { maximumFractionDigits: 2 });

/** Linhas "rótulo · valor" da identificação, só com o que foi preenchido. */
export function identityRows(i: PropertyIdentity, kind: string, place: string): [string, string][] {
  const address = formatAddress(i);
  const rows: [string, string | null][] = [
    ['Endereço', address ? [address, place, i.postalCode ? `CEP ${i.postalCode}` : null].filter(Boolean).join(' · ') : null],
    ['Matrícula', i.registryNumber],
    ['Cartório de registro', i.registryOffice],
    ['Inscrição imobiliária (IPTU)', i.municipalTaxId],
    [kind === 'apartment' ? 'Área privativa' : 'Área construída', i.privateAreaM2 !== null ? `${fmtNumber(i.privateAreaM2)} m²` : null],
    ['Área do terreno', i.landAreaM2 !== null ? `${fmtNumber(i.landAreaM2)} m²` : null],
    [
      'Cômodos',
      [
        i.bedrooms !== null ? `${i.bedrooms} ${i.bedrooms === 1 ? 'quarto' : 'quartos'}` : null,
        i.bathrooms !== null ? `${i.bathrooms} ${i.bathrooms === 1 ? 'banheiro' : 'banheiros'}` : null,
        i.parkingSpaces !== null ? `${i.parkingSpaces} ${i.parkingSpaces === 1 ? 'vaga' : 'vagas'}` : null,
      ]
        .filter(Boolean)
        .join(' · ') || null,
    ],
    ['Construtora', i.builderName],
    [kind === 'apartment' ? 'Condomínio' : 'Condomínio ou loteamento', i.developmentName],
  ];
  return rows.filter((r): r is [string, string] => Boolean(r[1]));
}

const BRAND = '#1a5c4c';
const INK = '#1c1917';
const MUTED = '#57534e';
const LINE = '#d6d3d1';
const DANGER = '#b42318';
const MARGIN = 56;

/**
 * As fontes padrão do PDF (Helvetica) só cobrem o alfabeto latino (WinAnsi), que inclui
 * todos os acentos do português. Qualquer outro caractere (emoji, setas...) vira "?"
 * em vez de sair como lixo no arquivo.
 */
const WIN_ANSI_EXTRA = new Set('€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ');
export function pdfText(value: string | null | undefined): string {
  if (!value) return '';
  let out = '';
  // Emojis e afins somem (não têm equivalente); outros caracteres fora da fonte viram "?".
  const cleaned = value.normalize('NFC').replace(/[\p{Extended_Pictographic}\u200d\ufe0e\ufe0f]/gu, '');
  for (const ch of cleaned) {
    const code = ch.codePointAt(0)!;
    if (ch === '\n' || (code >= 0x20 && code <= 0x7e) || (code >= 0xa0 && code <= 0xff) || WIN_ANSI_EXTRA.has(ch)) {
      out += ch;
    } else if (ch === '\t') {
      out += ' ';
    } else if (code >= 0x20) {
      out += '?';
    }
  }
  return out.replace(/ {2,}/g, ' ').trim();
}

function brDate(iso: string | null | undefined) {
  if (!iso) return '—';
  const [y, m, d] = iso.slice(0, 10).split('-');
  return `${d}/${m}/${y}`;
}

function brDateTime(date: Date) {
  return new Intl.DateTimeFormat('pt-BR', {
    dateStyle: 'short',
    timeStyle: 'short',
    timeZone: 'America/Sao_Paulo',
  }).format(date);
}

/** Dia de um instante, no fuso de São Paulo (um prazo que vence às 23h não vira o dia seguinte). */
function brDay(date: Date) {
  return new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeZone: 'America/Sao_Paulo' }).format(date);
}

const shortHash = (hash: string | null) => (hash ? `${hash.slice(0, 8)}…${hash.slice(-6)}` : '—');
const category = (key: string) => CATEGORIES[key as Category] ?? key;


const ISSUE_LABEL = ISSUE_STATUSES as Record<string, string>;
const FEATURE_LABEL = new Map<string, string>(FEATURES.map((f) => [f.key, f.label]));
const VALIDITY_LABEL = { expired: 'Vencido', expiring: 'Vence em breve', valid: 'Válido', none: 'Sem vencimento' } as const;
const TASK_STATUS_LABEL = { overdue: 'Atrasada', due_soon: 'Próxima', scheduled: 'Em dia' } as const;
/** Garantia que acaba nos próximos 90 dias aparece como "acaba em breve". */
const WARRANTY_SOON_DAYS = 90;

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** Até `max` nomes de arquivo, e quantos ficaram de fora. */
function fileList(names: string[], max = 4) {
  if (!names.length) return '';
  const shown = names.slice(0, max).join(', ');
  return names.length > max ? `${shown} e mais ${names.length - max}` : shown;
}

/**
 * Dossiê em formato editorial: capa, índice, nove seções numeradas, cada uma começando em página
 * própria, e cabeçalho e rodapé em todas as páginas. Tudo o que é previsão (próxima data do plano,
 * solicitação em andamento, orçamento) aparece separado e rotulado do que foi executado e registrado.
 */
export async function renderDossierPdf(d: DossierData): Promise<Buffer> {
  const doc = new PDFDocument({
    size: 'A4',
    margins: { top: MARGIN + 6, bottom: MARGIN + 14, left: MARGIN, right: MARGIN },
    bufferPages: true,
    info: {
      Title: pdfText(`Dossiê digital do imóvel — ${d.property.name}`),
      Author: 'Zelo',
      Subject: `Código de verificação ${formatDossierCode(d.code)}`,
      CreationDate: d.createdAt,
    },
  });
  const chunks: Buffer[] = [];
  doc.on('data', (c: Buffer) => chunks.push(c));
  const done = new Promise<Buffer>((resolve, reject) => {
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
  });

  const pageWidth = doc.page.width - MARGIN * 2;
  const bottom = () => doc.page.height - doc.page.margins.bottom;
  const ensureSpace = (height: number) => {
    if (doc.y + height > bottom()) doc.addPage();
  };
  const text = (value: string | null | undefined) => pdfText(value);
  const currentPage = () => {
    const r = doc.bufferedPageRange();
    return r.start + r.count - 1;
  };

  const toc: { num: number; title: string; page: number }[] = [];

  /** Seção numerada: começa em página nova e entra no índice. */
  function section(num: number, title: string, intro?: string) {
    doc.addPage();
    toc.push({ num, title, page: currentPage() });
    doc.addNamedDestination(`secao-${num}`);
    doc
      .font('Helvetica-Bold')
      .fontSize(8.5)
      .fillColor(BRAND)
      .text(`SEÇÃO ${String(num).padStart(2, '0')}`, MARGIN, doc.y, { width: pageWidth, characterSpacing: 1.2 });
    doc.moveDown(0.3).font('Helvetica-Bold').fontSize(20).fillColor(INK).text(text(title), { width: pageWidth });
    if (intro) doc.moveDown(0.35).font('Helvetica').fontSize(10).fillColor(MUTED).text(text(intro), { width: pageWidth, lineGap: 1.5 });
    doc.moveDown(0.7);
    rule(BRAND, 1.2, 60);
    doc.moveDown(1);
  }

  function sub(title: string, subtitle?: string) {
    ensureSpace(70);
    doc.moveDown(0.4);
    doc.font('Helvetica-Bold').fontSize(12).fillColor(BRAND).text(text(title), MARGIN, doc.y, { width: pageWidth });
    if (subtitle) doc.moveDown(0.15).font('Helvetica').fontSize(9).fillColor(MUTED).text(text(subtitle), { width: pageWidth });
    doc.moveDown(0.5);
  }

  function note(value: string, color = MUTED) {
    doc.font('Helvetica').fontSize(8.5).fillColor(color).text(text(value), MARGIN, doc.y, { width: pageWidth, lineGap: 1 });
    doc.moveDown(0.6);
  }

  function empty(value: string) {
    doc.font('Helvetica-Oblique').fontSize(9.5).fillColor(MUTED).text(text(value), MARGIN, doc.y, { width: pageWidth });
    doc.moveDown(0.8);
  }

  function rule(color = LINE, width = 0.5, length = pageWidth) {
    doc.moveTo(MARGIN, doc.y).lineTo(MARGIN + length, doc.y).lineWidth(width).strokeColor(color).stroke();
  }

  /** Tabela simples: quebra de página repete o cabeçalho. */
  function table(columns: { title: string; width: number; align?: 'left' | 'right' }[], rows: string[][]) {
    const pad = 4;
    const widths = columns.map((c) => c.width * pageWidth);
    const drawHeader = () => {
      doc.font('Helvetica-Bold').fontSize(8);
      // Título de coluna longo quebra em duas linhas: a faixa cresce junto, sem invadir a primeira linha.
      const titleH = Math.max(
        ...columns.map((c, i) => doc.heightOfString(text(c.title.toUpperCase()) || ' ', { width: widths[i]! - pad * 2 })),
      );
      const headerH = titleH + 10;
      const y = doc.y;
      doc.rect(MARGIN, y, pageWidth, headerH).fill('#f5f5f4');
      let x = MARGIN;
      doc.font('Helvetica-Bold').fontSize(8).fillColor(MUTED);
      columns.forEach((c, i) => {
        doc.text(text(c.title.toUpperCase()), x + pad, y + 5.5, { width: widths[i]! - pad * 2, align: c.align ?? 'left' });
        x += widths[i]!;
      });
      doc.y = y + headerH;
    };
    ensureSpace(44);
    drawHeader();
    doc.font('Helvetica').fontSize(9).fillColor(INK);
    for (const row of rows) {
      const heights = row.map((cell, i) => doc.heightOfString(text(cell), { width: widths[i]! - pad * 2 }));
      const h = Math.max(...heights) + pad * 2;
      if (doc.y + h > bottom()) {
        doc.addPage();
        drawHeader();
        doc.font('Helvetica').fontSize(9).fillColor(INK);
      }
      const y = doc.y;
      let x = MARGIN;
      row.forEach((cell, i) => {
        const c = columns[i]!;
        doc.text(text(cell), x + pad, y + pad, { width: widths[i]! - pad * 2, align: c.align ?? 'left' });
        x += widths[i]!;
      });
      doc.y = y + h;
      rule();
    }
    doc.x = MARGIN;
    doc.moveDown(0.6);
  }

  /** Grade de números grandes, como a de um relatório anual. */
  function statGrid(stats: [string, string][], perRow: number) {
    const gap = 10;
    const boxW = (pageWidth - gap * (perRow - 1)) / perRow;
    const boxH = 64;
    let y = doc.y;
    stats.forEach(([value, label], i) => {
      const col = i % perRow;
      if (col === 0 && i > 0) y += boxH + gap;
      const x = MARGIN + col * (boxW + gap);
      doc.roundedRect(x, y, boxW, boxH, 6).lineWidth(0.8).strokeColor(LINE).stroke();
      doc.font('Helvetica-Bold').fontSize(value.length > 9 ? 13 : 19).fillColor(BRAND).text(text(value), x + 10, y + 12, {
        width: boxW - 20,
        lineBreak: false,
      });
      doc.font('Helvetica').fontSize(8.5).fillColor(MUTED).text(text(label), x + 10, y + 40, { width: boxW - 20 });
    });
    doc.y = y + boxH + 16;
    doc.x = MARGIN;
  }

  // -------------------------------------------------------------------------
  // Dados de apoio
  // -------------------------------------------------------------------------
  const m = d.manifest;
  const place = [d.property.city, d.property.state].filter(Boolean).join(' / ');
  const valid = d.records.filter((r) => !r.voidedAt);
  const plan = m.plan ?? d.tasks.filter((t) => t.active).map((t) => ({ ...t, category: t.category as Category }));
  const overdue = plan.filter((t) => taskStatus(t.nextDueDate, d.today) === 'overdue').length;
  const requests = m.requests ?? [];
  const doneRequests = requests.filter((r) => r.status === 'done');
  const openRequests = requests.filter((r) => r.status !== 'done');
  const openIncluded = m.openRequestsIncluded ?? false;
  const docsValidity = m.documents.map((doc_) => ({ ...doc_, validity: documentValidity(doc_.expiresOn, d.today) }));
  const expiredDocs = docsValidity.filter((x) => x.validity === 'expired');
  const expiringDocs = docsValidity.filter((x) => x.validity === 'expiring');
  const equipmentName = new Map(d.equipment.map((e) => [e.id, e.name]));
  const warranties = [
    ...d.equipment
      .filter((e) => countsAsWarranty({ until: e.warrantyUntil, inactive: Boolean(e.retiredOn), sealed: true }))
      .map((e) => ({ item: e.name, origin: `Equipamento · ${category(e.category)}`, until: e.warrantyUntil! })),
    // No dossiê só entram serviços selados.
    ...valid
      .filter((r) => countsAsWarranty({ until: r.warrantyUntil, inactive: false, sealed: true }))
      .map((r) => ({ item: r.title, origin: `Serviço #${r.sealSeq}${r.providerName ? ` · ${r.providerName}` : ''}`, until: r.warrantyUntil! })),
  ].sort((a, b) => a.until.localeCompare(b.until));
  const activeWarranties = warranties.filter((w) => w.until >= d.today);
  const registeredAt = m.profile?.registeredAt ?? m.ownership[0]?.at ?? null;
  const policies = m.insurance ?? [];
  const inspectionList = m.inspections ?? [];
  const lastInspection = inspectionList.at(-1) ?? null;
  const renovationList = m.renovations ?? [];
  const technicalRenovations = renovationList.filter((r) => TECHNICAL_RENOVATION_CATEGORIES.includes(r.category));

  // -------------------------------------------------------------------------
  // Capa
  // -------------------------------------------------------------------------
  doc.rect(0, 0, doc.page.width, 150).fill(BRAND);
  doc.font('Helvetica-Bold').fontSize(22).fillColor('#ffffff').text('Zelo', MARGIN, 50);
  doc.font('Helvetica').fontSize(12).fillColor('#d1e7e0').text('Dossiê digital do imóvel', MARGIN, 82);

  doc.font('Helvetica-Bold').fontSize(26).fillColor(INK).text(text(d.property.name), MARGIN, 190, { width: pageWidth });
  const facts = [
    PROPERTY_KIND_LABEL[d.property.kind],
    place,
    d.property.builtYear ? `construído em ${d.property.builtYear}` : null,
    d.property.handoverDate ? `entregue em ${brDate(d.property.handoverDate)}` : null,
  ].filter(Boolean);
  doc.moveDown(0.3).font('Helvetica').fontSize(12).fillColor(MUTED).text(text(facts.join(' · ')), { width: pageWidth });

  doc.y += 24;
  const coverStats: [string, string][] = [
    [String(valid.length), valid.length === 1 ? 'serviço registrado' : 'serviços registrados'],
    [String(plan.length), 'manutenções no plano'],
    [plan.length ? `${Math.round(((plan.length - overdue) / plan.length) * 100)}%` : '—', 'do plano em dia'],
    [String(activeWarranties.length), activeWarranties.length === 1 ? 'garantia vigente' : 'garantias vigentes'],
  ];
  statGrid(coverStats, 4);
  if (valid.length) {
    const first = valid.reduce((a, r) => (r.performedOn < a ? r.performedOn : a), valid[0]!.performedOn);
    const last = valid.reduce((a, r) => (r.performedOn > a ? r.performedOn : a), valid[0]!.performedOn);
    doc.font('Helvetica').fontSize(10).fillColor(MUTED).text(text(`Histórico de ${brDate(first)} a ${brDate(last)}.`), MARGIN, doc.y, {
      width: pageWidth,
    });
  }

  // Quadro de verificação
  const qr = await QRCode.toBuffer(d.verifyUrl, { type: 'png', margin: 1, width: 360, errorCorrectionLevel: 'M' });
  const vY = doc.page.height - MARGIN - 14 - 170;
  doc.roundedRect(MARGIN, vY, pageWidth, 160, 8).fill('#f0f7f5');
  doc.image(qr, MARGIN + 18, vY + 18, { width: 124 });
  const vx = MARGIN + 162;
  const vw = pageWidth - 180;
  doc.font('Helvetica-Bold').fontSize(12).fillColor(BRAND).text('Confira a autenticidade', vx, vY + 20, { width: vw });
  doc
    .font('Helvetica')
    .fontSize(9.5)
    .fillColor(INK)
    .text(
      text(
        'Cada serviço deste dossiê foi selado com uma impressão digital (SHA-256) encadeada à do anterior: qualquer alteração depois do selo fica evidente. Escaneie o código ou acesse o endereço abaixo para conferir se o histórico continua igual ao desta emissão.',
      ),
      vx,
      doc.y + 4,
      { width: vw },
    );
  doc.moveDown(0.5).font('Helvetica-Bold').fontSize(13).fillColor(INK).text(formatDossierCode(d.code), vx, doc.y, { width: vw });
  doc.font('Helvetica').fontSize(8.5).fillColor(MUTED).text(text(d.verifyUrl), vx, doc.y + 2, { width: vw });
  doc
    .font('Helvetica')
    .fontSize(8.5)
    .fillColor(MUTED)
    .text(
      text(
        `Emitido em ${brDateTime(d.createdAt)} por ${d.generatedByName}.${
          ` Verificação disponível até ${brDay(d.expiresAt)}; o proprietário pode prorrogar até 5 anos depois da emissão.`
        }`,
      ),
      MARGIN,
      vY - 22,
      { width: pageWidth },
    );

  // Página do índice: preenchida no fim, quando as páginas de cada seção já são conhecidas.
  doc.addPage();
  const tocPage = currentPage();

  // -------------------------------------------------------------------------
  // 1. Resumo
  // -------------------------------------------------------------------------
  section(
    1,
    'Resumo do imóvel',
    'Um retrato do imóvel na data da emissão: o que foi feito, o que está guardado e o que pede atenção.',
  );
  statGrid(
    [
      [String(valid.length), valid.length === 1 ? 'serviço realizado e registrado' : 'serviços realizados e registrados'],
      [String(doneRequests.length), doneRequests.length === 1 ? 'solicitação concluída' : 'solicitações concluídas'],
      [openIncluded ? String(openRequests.length) : '—', 'solicitações em andamento'],
      [String(m.documents.length), m.documents.length === 1 ? 'documento guardado' : 'documentos guardados'],
      [String(d.equipment.filter((e) => !e.retiredOn).length), 'equipamentos em uso'],
      [String(activeWarranties.length), activeWarranties.length === 1 ? 'garantia vigente' : 'garantias vigentes'],
    ],
    3,
  );

  sub('Estado documental', 'Documentos essenciais para este tipo de imóvel e situação da papelada na emissão.');
  const essentials = ESSENTIAL_DOCUMENTS[d.property.kind].map((e) => {
    const found = m.documents.filter((x) => (e.types as string[]).includes(x.type));
    const withFile = found.some((x) => x.files.length > 0);
    return [e.label, withFile ? 'Guardado, com arquivo' : found.length ? 'Guardado, sem arquivo' : 'Não guardado no Zelo'];
  });
  const docTitles = (list: typeof docsValidity) =>
    list.map((x) => `${x.title} (${brDate(x.expiresOn)})`).join('; ');
  table(
    [
      { title: 'Item', width: 0.42 },
      { title: 'Situação', width: 0.58 },
    ],
    [
      ...essentials,
      ['Documentos vencidos', expiredDocs.length ? `${expiredDocs.length}: ${docTitles(expiredDocs)}` : 'Nenhum'],
      [
        `Vencem nos próximos 60 dias`,
        expiringDocs.length ? `${expiringDocs.length}: ${docTitles(expiringDocs)}` : 'Nenhum',
      ],
      [
        'Garantias',
        `${plural(activeWarranties.length, 'vigente', 'vigentes')} · ${plural(warranties.length - activeWarranties.length, 'expirada', 'expiradas')}`,
      ],
      ['Plano de manutenção', plan.length ? (overdue ? plural(overdue, 'manutenção atrasada', 'manutenções atrasadas') : 'Nenhuma atrasada') : 'Sem plano ativo'],
      ['Seguro', policies.length ? policies.map((p) => `${p.insurer}, até ${brDate(p.endsOn)}`).join('; ') : 'Nenhuma apólice vigente guardada'],
      [
        'Última vistoria',
        lastInspection
          ? `${inspectionTitle(lastInspection.kind)} em ${brDate(lastInspection.performedOn)}`
          : 'Nenhuma vistoria finalizada',
      ],
      ...(technicalRenovations.length
        ? [
            [
              'Reformas técnicas com ART ou RRT',
              `${technicalRenovations.filter((r) => r.technical?.artNumber).length} de ${technicalRenovations.length}`,
            ],
          ]
        : []),
      ['Identificação (endereço e registro)', m.identity ? 'Incluída nesta emissão' : 'Não incluída nesta emissão'],
      ['Dados conferidos pelo proprietário', m.dataConfirmedAt ? `Em ${brDay(new Date(m.dataConfirmedAt))}` : 'Ainda não conferidos'],
    ],
  );

  if (d.passport) {
    sub(
      `Passaporte do imóvel: ${d.passport.percent}% completo`,
      'Quanto da documentação e da história do imóvel estava guardado no Zelo na emissão.',
    );
    const groups = [...new Set(d.passport.items.map((i) => i.group))];
    table(
      [
        { title: 'Item', width: 0.46 },
        { title: 'Situação', width: 0.54 },
      ],
      groups.flatMap((g) =>
        d.passport!.items
          .filter((i) => i.group === g)
          .map((i) => [`${i.label}\n${PASSPORT_GROUPS[g]}`, i.missing ? `${i.score > 0 ? 'Em parte' : 'Falta'}: ${i.missing}` : 'Completo']),
      ),
    );
  }

  const period = valid.length
    ? `O histórico registrado vai de ${brDate(valid.reduce((a, r) => (r.performedOn < a ? r.performedOn : a), valid[0]!.performedOn))} a ${brDate(valid.reduce((a, r) => (r.performedOn > a ? r.performedOn : a), valid[0]!.performedOn))}.`
    : 'Ainda não há serviços selados.';
  note(
    `${registeredAt ? `Imóvel no Zelo desde ${brDay(new Date(registeredAt))}. ` : ''}${period}${
      d.unsealedCount
        ? ` ${d.unsealedCount} ${d.unsealedCount === 1 ? 'serviço recente ainda não selado ficou' : 'serviços recentes ainda não selados ficaram'} fora deste dossiê.`
        : ''
    }`,
    INK,
  );
  if (d.includeCosts) {
    const total = valid.reduce((sum, r) => sum + (r.costCents ?? 0), 0);
    const withoutCost = valid.filter((r) => r.costCents === null).length;
    note(
      `Total registrado em serviços: ${formatMoney(total)}. É a soma dos serviços com valor informado${
        withoutCost ? ` (${withoutCost} sem valor)` : ''
      }; orçamentos e solicitações em andamento não entram nessa conta.`,
      INK,
    );
  }

  // -------------------------------------------------------------------------
  // 2. Identificação
  // -------------------------------------------------------------------------
  section(2, 'Identificação do imóvel', 'Dados principais, características e passagens de proprietário.');
  const profile = m.profile;
  const featureLabels = (profile?.features ?? d.property.features).map((k) => FEATURE_LABEL.get(k) ?? k);
  table(
    [
      { title: 'Dados principais', width: 0.32 },
      { title: '', width: 0.68 },
    ],
    [
      ['Nome', d.property.name],
      ['Tipo', PROPERTY_KIND_LABEL[d.property.kind]],
      ...(place ? [['Cidade', place]] : []),
      ...((profile?.builtYear ?? d.property.builtYear) ? [['Ano de construção', String(profile?.builtYear ?? d.property.builtYear)]] : []),
      ...((profile?.handoverDate ?? d.property.handoverDate)
        ? [['Entrega das chaves', brDate(profile?.handoverDate ?? d.property.handoverDate)]]
        : []),
      ...(registeredAt ? [['No Zelo desde', brDay(new Date(registeredAt))]] : []),
      ['Características', featureLabels.length ? featureLabels.join(' · ') : 'Nenhuma informada'],
    ],
  );
  const identity = m.identity ? identityRows(m.identity, d.property.kind, place) : [];
  sub('Endereço e registro');
  if (identity.length) {
    table(
      [
        { title: 'Identificação', width: 0.32 },
        { title: '', width: 0.68 },
      ],
      identity,
    );
  } else {
    empty(
      m.identity
        ? 'Os dados de identificação (endereço, matrícula, áreas) ainda não foram preenchidos.'
        : 'O endereço e os dados de registro não foram incluídos nesta emissão. Peça ao proprietário se precisar deles.',
    );
  }
  if (m.rooms) {
    sub('Ambientes', m.rooms.length ? `${plural(m.rooms.length, 'ambiente cadastrado', 'ambientes cadastrados')}.` : undefined);
    if (m.rooms.length) {
      table(
        [
          { title: 'Ambiente', width: 0.5 },
          { title: 'Tipo', width: 0.3 },
          { title: 'Andar', width: 0.2 },
        ],
        m.rooms.map((r) => [r.name, roomKindNote(r.name, r.kind) ?? '—', r.floor ?? '—']),
      );
    } else {
      empty('Nenhum ambiente cadastrado.');
    }
  }
  note(
    m.dataConfirmedAt
      ? `O proprietário conferiu estes dados em ${brDay(new Date(m.dataConfirmedAt))}.`
      : 'O proprietário ainda não conferiu estes dados no Zelo.',
  );
  sub('O imóvel e seus proprietários');
  const owners = m.ownership;
  table(
    [
      { title: 'Passagem de proprietário', width: 0.68 },
      { title: 'Data', width: 0.32 },
    ],
    owners.map((o, i) => [
      o.kind === 'registered' ? 'Cadastro no Zelo' : `Transferência ao ${i + 1}º proprietário`,
      brDay(new Date(o.at)),
    ]),
  );
  note(
    `${owners.length === 1 ? 'O imóvel está com o mesmo proprietário desde o cadastro.' : `O histórico passou por ${owners.length} proprietários, sempre com os selos intactos.`} As transferências são feitas dentro do Zelo, de conta para conta; o dossiê mostra só as datas, sem identificar os proprietários anteriores. Não substitui a matrícula do cartório.`,
  );

  // -------------------------------------------------------------------------
  // 3. Histórico de serviços
  // -------------------------------------------------------------------------
  section(
    3,
    'Histórico de serviços',
    'Serviços realizados e registrados, selados na ordem em que entraram na cadeia (o número é a posição de cada um).',
  );
  const interventions = valid.filter((r) => r.kind && INTERVENTION_KINDS.includes(r.kind as RecordKind));
  if (interventions.length) {
    sub(
      'Reformas, instalações e trocas',
      'Os serviços que mudaram o imóvel, separados da manutenção de rotina. Os detalhes de cada um estão logo abaixo, pelo número do selo.',
    );
    table(
      [
        { title: 'Data', width: 0.14 },
        { title: 'Serviço', width: 0.5 },
        { title: 'Prestador', width: 0.26 },
        { title: 'Selo', width: 0.1, align: 'right' },
      ],
      [...interventions]
        .sort((a, b) => b.performedOn.localeCompare(a.performedOn))
        .map((r) => [
          brDate(r.performedOn),
          `${r.title}\n${[RECORD_KINDS[r.kind as RecordKind], r.equipmentName ?? category(r.category)].join(' · ')}`,
          r.providerName ?? '—',
          `#${r.sealSeq}`,
        ]),
    );
  }
  sub('Todos os serviços selados');
  if (!d.records.length) empty('Ainda não há serviços selados.');
  for (const r of d.records) {
    const meta = [
      r.kind ? RECORD_KINDS[r.kind as RecordKind] : null,
      category(r.category),
      r.equipmentName ? `equipamento: ${r.equipmentName}` : null,
      r.providerName,
      d.includeCosts && r.costCents !== null ? formatMoney(r.costCents) : null,
      r.warrantyUntil ? `garantia até ${brDate(r.warrantyUntil)}` : null,
    ].filter(Boolean);
    const origin = [
      r.planned ? 'Origem: plano de manutenção' : null,
      r.requestTitle ? `Solicitação: ${r.requestTitle}` : null,
    ].filter(Boolean);
    const files = r.attachmentNames.length ? `Comprovantes e fotos: ${fileList(r.attachmentNames)}` : '';
    const description = r.description ? (r.description.length > 600 ? `${r.description.slice(0, 600)}…` : r.description) : '';
    const estimate =
      44 + (description ? doc.font('Helvetica').fontSize(9).heightOfString(text(description), { width: pageWidth - 40 }) : 0);
    ensureSpace(estimate + (r.voidedAt ? 14 : 0));

    const y = doc.y;
    doc.font('Helvetica-Bold').fontSize(9).fillColor(BRAND).text(`#${r.sealSeq}`, MARGIN, y, { width: 36 });
    doc
      .font('Helvetica-Bold')
      .fontSize(10.5)
      .fillColor(r.voidedAt ? MUTED : INK)
      .text(text(`${brDate(r.performedOn)}  ·  ${r.title}`), MARGIN + 40, y, { width: pageWidth - 40 });
    doc.font('Helvetica').fontSize(9).fillColor(MUTED).text(text(meta.join(' · ')), MARGIN + 40, doc.y + 1, { width: pageWidth - 40 });
    if (origin.length) doc.text(text(origin.join(' · ')), MARGIN + 40, doc.y + 1, { width: pageWidth - 40 });
    if (description) doc.fillColor(INK).text(text(description), MARGIN + 40, doc.y + 2, { width: pageWidth - 40 });
    if (files) doc.font('Helvetica').fontSize(8.5).fillColor(MUTED).text(text(files), MARGIN + 40, doc.y + 2, { width: pageWidth - 40 });
    if (r.voidedAt) {
      doc
        .font('Helvetica-Bold')
        .fontSize(9)
        .fillColor(DANGER)
        .text(text(`Anulado em ${brDate(r.voidedAt.toISOString())}: ${r.voidReason ?? ''}`), MARGIN + 40, doc.y + 2, {
          width: pageWidth - 40,
        });
    }
    doc
      .font('Courier')
      .fontSize(7.5)
      .fillColor(MUTED)
      .text(`selo ${shortHash(r.sealHash)} · selado em ${brDateTime(r.sealedAt!)}`, MARGIN + 40, doc.y + 2, { width: pageWidth - 40 });
    doc.moveDown(0.5);
    rule();
    doc.moveDown(0.5);
  }

  // -------------------------------------------------------------------------
  // 4. Solicitações
  // -------------------------------------------------------------------------
  section(
    4,
    'Solicitações',
    'Pedidos de serviço acompanhados no Zelo. Só as concluídas viraram serviço realizado; as em andamento ainda não foram executadas. Solicitações canceladas não aparecem.',
  );
  sub('Concluídas');
  if (doneRequests.length) {
    const withCosts = d.includeCosts;
    table(
      [
        { title: 'Concluída em', width: 0.15 },
        { title: 'Solicitação', width: withCosts ? 0.4 : 0.55 },
        { title: 'Serviço registrado', width: 0.3 },
        ...(withCosts ? [{ title: 'Orçamento aprovado', width: 0.15, align: 'right' as const }] : []),
      ],
      [...doneRequests]
        .sort((a, b) => (b.closedOn ?? '').localeCompare(a.closedOn ?? ''))
        .map((r) => {
          const q = d.approvedQuotes.get(r.id);
          return [
            brDate(r.closedOn),
            `${r.title}\n${category(r.category)} · aberta em ${brDate(r.requestedOn)}`,
            r.recordSeq ? `Selo #${r.recordSeq} (seção 3)` : 'Sem serviço selado neste dossiê',
            ...(withCosts ? [q ? `${formatMoney(q.amountCents)}${q.providerName ? `\n${q.providerName}` : ''}` : '—'] : []),
          ];
        }),
    );
    if (d.includeCosts) {
      note('Orçamento aprovado é o valor combinado antes do serviço. O gasto efetivo é o valor informado no serviço registrado.');
    }
  } else {
    empty('Nenhuma solicitação concluída.');
  }
  sub('Em andamento', 'Ainda não executadas: não são serviços realizados.');
  if (!openIncluded) {
    empty('As solicitações em andamento não foram incluídas nesta emissão.');
  } else if (openRequests.length) {
    table(
      [
        { title: 'Situação', width: 0.2 },
        { title: 'Solicitação', width: 0.5 },
        { title: 'Aberta em', width: 0.15 },
        { title: 'Marcada para', width: 0.15 },
      ],
      openRequests.map((r) => [
        ISSUE_LABEL[r.status] ?? r.status,
        `${r.title}\n${category(r.category)}`,
        brDate(r.requestedOn),
        r.scheduledOn ? brDate(r.scheduledOn) : '—',
      ]),
    );
  } else {
    empty('Nenhuma solicitação em andamento.');
  }

  // -------------------------------------------------------------------------
  // 5. Equipamentos e garantias
  // -------------------------------------------------------------------------
  // -------------------------------------------------------------------------
  // 5. Reformas
  // -------------------------------------------------------------------------
  section(
    5,
    'Reformas',
    'Obras em andamento ou concluídas, com os ambientes atingidos e o responsável técnico. Reformas planejadas ou canceladas não aparecem.',
  );
  if (!m.renovations) {
    empty('Este dossiê foi emitido antes de o Zelo guardar as reformas.');
  } else if (renovationList.length) {
    table(
      [
        { title: 'Reforma', width: 0.34 },
        { title: 'Período', width: 0.2 },
        { title: 'Responsável técnico', width: 0.3 },
        { title: 'Selo', width: 0.16, align: 'right' },
      ],
      renovationList.map((r) => {
        const cost = d.renovationCosts.get(r.id);
        const money = cost
          ? `\n${[cost.budgetCents !== null ? `orçamento ${formatMoney(cost.budgetCents)}` : null, `pago ${formatMoney(cost.paidCents)}`]
              .filter(Boolean)
              .join(' · ')}`
          : '';
        const rooms = r.rooms.length ? `\n${r.rooms.join(', ')}` : '';
        const condo = r.condoApproval !== 'not_needed' ? `\nCondomínio: ${CONDO_APPROVALS[r.condoApproval].toLowerCase()}` : '';
        const tech = r.technical
          ? [
              r.technical.name,
              r.technical.registry,
              r.technical.artNumber ? `${responsibilityLabel(r.technical.artNumber)}${r.artFile ? ' (arquivo guardado)' : ''}` : null,
            ]
              .filter(Boolean)
              .join('\n')
          : TECHNICAL_RENOVATION_CATEGORIES.includes(r.category)
            ? 'Não informado'
            : '—';
        return [
          `${r.title}\n${category(r.category)} · ${RENOVATION_STATUSES[r.status]}${rooms}${condo}${money}`,
          r.status === 'done'
            ? `${brDate(r.startedOn)} a ${brDate(r.finishedOn)}`
            : `desde ${brDate(r.startedOn)}`,
          tech,
          r.recordSeq ? `#${r.recordSeq}` : '—',
        ];
      }),
    );
    note(
      'Reformas que mexem em estrutura, elétrica, hidráulica ou gás pedem um responsável técnico com ART (engenheiro) ou RRT (arquiteto), conforme a NBR 16280. A reforma concluída vira um serviço selado no histórico.',
    );
  } else {
    empty('Nenhuma reforma em andamento ou concluída registrada no Zelo.');
  }

  section(6, 'Equipamentos e garantias', 'Equipamentos cadastrados, inclusive os que saíram de uso, e as garantias do imóvel.');
  sub('Equipamentos');
  if (d.equipment.length) {
    table(
      [
        { title: 'Equipamento', width: 0.36 },
        { title: 'Fabricante / modelo', width: 0.26 },
        { title: 'Instalado em', width: 0.18 },
        { title: 'Garantia até', width: 0.2 },
      ],
      [...d.equipment.filter((e) => !e.retiredOn), ...d.equipment.filter((e) => e.retiredOn)].map((e) => [
        `${e.name}\n${[category(e.category), e.location].filter(Boolean).join(' · ')}${
          e.retiredOn
            ? `\nFora de uso desde ${brDate(e.retiredOn)}${
                e.replacedById && equipmentName.has(e.replacedById)
                  ? ` · substituído por ${equipmentName.get(e.replacedById)}`
                  : e.retiredReason
                    ? ` · ${RETIRE_REASONS[e.retiredReason as RetireReason] ?? ''}`
                    : ''
              }`
            : ''
        }`,
        [e.brand, e.model].filter(Boolean).join(' ') || '—',
        brDate(e.installedOn),
        e.retiredOn ? '—' : e.warrantyUntil ? brDate(e.warrantyUntil) : '—',
      ]),
    );
  } else {
    empty('Nenhum equipamento cadastrado.');
  }
  if (m.warranties) {
    sub(
      'Garantias da construção',
      'Prazos informados no Zelo a partir do termo de garantia ou do manual, com a manutenção que o termo exige e os serviços registrados para ela. O que vale é o termo.',
    );
    if (m.warranties.length) {
      table(
        [
          { title: 'Sistema', width: 0.3 },
          { title: 'Prazo', width: 0.24 },
          { title: 'Manutenção exigida', width: 0.46 },
        ],
        m.warranties.map((w) => {
          const status = w.endsOn < d.today ? 'Encerrada' : w.startsOn > d.today ? 'Ainda não começou' : 'Vigente';
          return [
            `${w.title}\n${CONSTRUCTION_SYSTEMS[w.system as ConstructionSystem] ?? ''}${w.source ? `\nFonte: ${w.source}` : ''}`,
            `${brDate(w.startsOn)} a ${brDate(w.endsOn)}\n${formatWarrantyMonths(w.months)} · ${status}`,
            w.maintenance.length
              ? w.maintenance
                  .map(
                    (x) =>
                      `${x.title}: ${x.doneCount ? `${plural(x.doneCount, 'registro', 'registros')}, último em ${brDate(x.lastDoneOn)}` : 'sem registro'}${x.overdue && status === 'Vigente' ? ' (atrasada)' : ''}`,
                  )
                  .join('\n')
              : 'Não informada',
          ];
        }),
      );
    } else {
      empty('Nenhuma garantia da construção cadastrada.');
    }
  }
  sub('Garantias', 'Dos equipamentos em uso e dos serviços registrados, situação conferida na data da emissão.');
  if (warranties.length) {
    const soon = addDays(d.today, WARRANTY_SOON_DAYS);
    table(
      [
        { title: 'Item', width: 0.36 },
        { title: 'Origem', width: 0.3 },
        { title: 'Garantia até', width: 0.16 },
        { title: 'Situação', width: 0.18 },
      ],
      warranties.map((w) => [
        w.item,
        w.origin,
        brDate(w.until),
        w.until < d.today ? 'Expirada' : w.until <= soon ? 'Vigente, acaba em breve' : 'Vigente',
      ]),
    );
  } else {
    empty('Nenhuma garantia registrada.');
  }

  // -------------------------------------------------------------------------
  // 7. Documentação
  // -------------------------------------------------------------------------
  section(
    7,
    'Documentação',
    'Documentos guardados no Zelo na data da emissão. A impressão digital de cada arquivo permite conferir se uma cópia é a mesma que estava aqui.',
  );
  if (docsValidity.length) {
    table(
      [
        { title: 'Documento', width: 0.32 },
        { title: 'Emissão', width: 0.12 },
        { title: 'Validade', width: 0.14 },
        { title: 'Situação', width: 0.14 },
        { title: 'Arquivos', width: 0.28 },
      ],
      docsValidity.map((x) => [
        `${x.title}\n${DOCUMENT_TYPES[x.type] ?? x.type}`,
        brDate(x.issuedOn),
        x.expiresOn ? `${brDate(x.expiresOn)}${x.validity === 'expired' ? ' (vencido)' : ''}` : 'sem vencimento',
        VALIDITY_LABEL[x.validity],
        x.files.length ? x.files.map((f) => `${f.name}\nsha ${f.sha256.slice(0, 16)}`).join('\n') : 'nenhum arquivo',
      ]),
    );
    note(
      d.allowFiles
        ? 'O proprietário liberou os arquivos: eles podem ser abertos na página de verificação enquanto o link estiver ativo, e só se continuarem iguais aos desta emissão.'
        : 'Os arquivos não foram liberados para quem recebe o link. Peça uma cópia ao proprietário e confira a impressão digital na página de verificação.',
    );
  } else {
    empty('Nenhum documento guardado no Zelo na data da emissão.');
  }

  // -------------------------------------------------------------------------
  // 8. Seguro e vistorias
  // -------------------------------------------------------------------------
  section(
    8,
    'Seguro e vistorias',
    'Apólices que valiam na emissão e as vistorias finalizadas no Zelo. Vistorias de entrada e saída de inquilino não entram: são da locação.',
  );
  sub('Seguros vigentes');
  if (!m.insurance) {
    empty('Este dossiê foi emitido antes de o Zelo guardar os seguros.');
  } else if (policies.length) {
    table(
      [
        { title: 'Seguradora', width: 0.34 },
        { title: 'Vigência', width: 0.26 },
        { title: 'Coberturas', width: 0.4 },
      ],
      policies.map((p) => [
        `${p.insurer}\n${POLICY_KINDS[p.kind] ?? p.kind}`,
        `${brDate(p.startsOn)} a ${brDate(p.endsOn)}`,
        p.coverages.length ? p.coverages.join(', ') : '—',
      ]),
    );
    note('Prêmio, franquia e limites de cada cobertura não entram no dossiê. Confira a apólice com o proprietário.');
  } else {
    empty('Nenhuma apólice vigente guardada no Zelo na emissão.');
  }
  sub('Vistorias e inspeções técnicas');
  if (!m.inspections) {
    empty('Este dossiê foi emitido antes de o Zelo guardar as vistorias.');
  } else if (inspectionList.length) {
    table(
      [
        { title: 'Vistoria', width: 0.3 },
        { title: 'Data', width: 0.13 },
        { title: 'Resultado', width: 0.3 },
        { title: 'Impressão digital', width: 0.27 },
      ],
      [...inspectionList].reverse().map((i) => {
        const risk =
          i.kind === 'technical'
            ? (Object.keys(RISK_LEVELS) as (keyof typeof RISK_LEVELS)[])
                .filter((k) => i.risks[k] > 0)
                .map((k) => `${i.risks[k]} de risco ${RISK_LEVELS[k].toLowerCase()}`)
                .join(', ')
            : '';
        const who =
          i.kind === 'technical'
            ? [i.inspectorName, i.technicalRegistry, i.artNumber ? responsibilityLabel(i.artNumber, 'ART') : null].filter(Boolean).join(' · ')
            : '';
        return [
          `${inspectionTitle(i.kind)}${who ? `\n${who}` : ''}`,
          brDate(i.performedOn),
          `${plural(i.items, 'item vistoriado', 'itens vistoriados')}\n${
            i.problems ? plural(i.problems, 'com problema', 'com problema') : 'nenhum problema'
          }${risk ? `\n${risk}` : ''}`,
          i.fingerprint ? `sha ${i.fingerprint.slice(0, 16)}` : '—',
        ];
      }),
    );
    note(
      'A impressão digital (SHA-256) foi gravada ao finalizar a vistoria, que fica travada. Ela confere o PDF da vistoria entregue pelo proprietário.',
    );
  } else {
    empty('Nenhuma vistoria finalizada no Zelo até a emissão.');
  }

  // -------------------------------------------------------------------------
  // 9. Manutenção
  // -------------------------------------------------------------------------
  section(
    9,
    'Manutenção',
    'O plano mostra previsões: a próxima data é quando a manutenção deve ser feita, não um serviço realizado. O que foi efetivamente executado aparece em "Manutenções realizadas".',
  );
  sub('Plano de manutenção', 'Manutenções periódicas acompanhadas no Zelo, com base nas normas de manutenção de edificações e nos manuais dos sistemas.');
  if (plan.length) {
    table(
      [
        { title: 'Manutenção', width: 0.34 },
        { title: 'Frequência', width: 0.16 },
        { title: 'Última execução', width: 0.17 },
        { title: 'Próxima prevista', width: 0.17 },
        { title: 'Situação', width: 0.16 },
      ],
      [...plan]
        .sort((a, b) => a.nextDueDate.localeCompare(b.nextDueDate))
        .map((t) => [
          `${t.title}\n${category(t.category)}`,
          formatInterval(t.intervalValue, t.intervalUnit),
          t.lastDoneOn ? brDate(t.lastDoneOn) : 'nunca registrada',
          brDate(t.nextDueDate),
          TASK_STATUS_LABEL[taskStatus(t.nextDueDate, d.today)],
        ]),
    );
  } else {
    empty('Nenhuma manutenção ativa no plano.');
  }
  const plannedDone = valid.filter((r) => r.planned).sort((a, b) => b.performedOn.localeCompare(a.performedOn));
  sub('Manutenções realizadas', 'Serviços do plano executados e registrados no histórico.');
  if (plannedDone.length) {
    table(
      [
        { title: 'Data', width: 0.14 },
        { title: 'Serviço', width: 0.5 },
        { title: 'Prestador', width: 0.26 },
        { title: 'Selo', width: 0.1, align: 'right' },
      ],
      plannedDone.map((r) => [brDate(r.performedOn), `${r.title}\n${category(r.category)}`, r.providerName ?? '—', `#${r.sealSeq}`]),
    );
  } else {
    empty('Nenhuma manutenção do plano registrada como feita até a emissão.');
  }

  if (m.building) {
    const b = m.building;
    sub(
      'Edifício e áreas comuns',
      'A unidade está ligada ao edifício no Zelo. Resumo do que a gestão compartilha com os moradores, na data da emissão; a manutenção das áreas comuns é responsabilidade do condomínio.',
    );
    table(
      [
        { title: 'Item', width: 0.34 },
        { title: 'Situação na emissão', width: 0.66 },
      ],
      [
        ['Edifício', b.name ? `${b.name}${b.unitName ? ` · ${b.unitName}` : ''}` : 'Não identificado (dossiê emitido sem o endereço)'],
        ['Ligada desde', brDate(b.linkedOn)],
        [
          'Plano das áreas comuns',
          b.plan.total
            ? `${b.plan.total} manutenções acompanhadas${b.plan.overdue ? `, ${b.plan.overdue} atrasadas` : ', todas em dia'}`
            : 'Sem plano no Zelo',
        ],
        ['Última vistoria ou inspeção', b.lastInspection ? `${inspectionTitle(b.lastInspection.kind)} em ${brDate(b.lastInspection.performedOn)}` : 'Nenhuma finalizada'],
        ['Garantias vigentes', b.warranties.length ? b.warranties.map((w) => `${w.title} (até ${brDate(w.endsOn)})`).join('\n') : 'Nenhuma cadastrada'],
        [
          'Documentos liberados aos moradores',
          b.documents.length ? b.documents.map((x) => `${x.title}${x.expiresOn ? ` (vence em ${brDate(x.expiresOn)})` : ''}`).join('\n') : 'Nenhum',
        ],
      ],
    );
  }

  if (m.buildingHealth) {
    const h = m.buildingHealth;
    sub(
      'Saúde do edifício na emissão',
      `Situação de cada área em ${brDate(h.asOf)}, pelas regras do Zelo (versão ${h.rulesVersion}). É um retrato da organização da manutenção, não um laudo técnico.`,
    );
    table(
      [
        { title: 'Área', width: 0.28 },
        { title: 'Situação', width: 0.2 },
        { title: 'Por quê', width: 0.52 },
      ],
      h.areas.map((a) => [HEALTH_AREA_LABELS[a.area], HEALTH_LEVELS[a.level], a.reason]),
    );
    note(
      `Unidades no cadastro: ${h.metrics.unitsTotal}, das quais ${h.metrics.unitsLinked} ligadas ao Zelo pelos moradores.`,
    );
  }

  if (m.meetings?.length) {
    sub(
      'Assembleias',
      'As deliberações que a gestão registrou e liberou aos moradores, como estavam na emissão. Não substituem a ata assinada.',
    );
    table(
      [
        { title: 'Data', width: 0.16 },
        { title: 'Assembleia', width: 0.3 },
        { title: 'Deliberações', width: 0.54 },
      ],
      m.meetings.map((x) => [
        brDate(x.heldOn),
        `${x.title}\n${MEETING_KINDS[x.kind]}${x.documentId ? ' · ata entre os documentos' : ''}`,
        x.decisions.length ? x.decisions.map((t) => `• ${t}`).join('\n') : 'Sem deliberações registradas',
      ]),
    );
  }

  // -------------------------------------------------------------------------
  // 10. Fotos
  // -------------------------------------------------------------------------
  let next = 10;
  const leftOut = { ...d.photosLeftOut };
  if (d.photos.length || leftOut.format + leftOut.limit + leftOut.unreadable > 0) {
    section(next++, 'Fotos dos serviços', 'Algumas das fotos anexadas aos serviços selados, das mais recentes às mais antigas.');
    const cols = 2;
    const gap = 14;
    const cellW = (pageWidth - gap * (cols - 1)) / cols;
    const imgH = 170;
    let col = 0;
    let rowY = doc.y;
    for (const photo of d.photos) {
      if (col === 0 && rowY + imgH + 30 > bottom()) {
        doc.addPage();
        rowY = doc.y;
      }
      const x = MARGIN + col * (cellW + gap);
      let shown = true;
      try {
        doc.image(photo.data, x, rowY, { fit: [cellW, imgH], align: 'center', valign: 'center' });
      } catch {
        shown = false;
        leftOut.unreadable++;
        doc.rect(x, rowY, cellW, imgH).fill('#f5f5f4');
      }
      doc.font('Helvetica').fontSize(8.5).fillColor(MUTED).text(text(shown ? photo.caption : `${photo.caption} · a foto não pôde ser mostrada`), x, rowY + imgH + 4, {
        width: cellW,
        height: 22,
        ellipsis: true,
      });
      col++;
      if (col === cols) {
        col = 0;
        rowY += imgH + 34;
      }
    }
    doc.y = rowY + (col ? imgH + 34 : 0);
    const note = photosLeftOutNote(leftOut, d.maxPhotos, 'nos serviços do Histórico');
    if (note) {
      doc.x = MARGIN;
      doc.font('Helvetica').fontSize(9).fillColor(MUTED).text(text(note), MARGIN, doc.y, { width: pageWidth });
      doc.moveDown(0.6);
    }
    doc.x = MARGIN;
  }

  // -------------------------------------------------------------------------
  // Autenticidade
  // -------------------------------------------------------------------------
  section(next, 'Autenticidade e método', 'Como este dossiê foi feito e como conferir que nada mudou.');
  doc
    .font('Helvetica')
    .fontSize(9.5)
    .fillColor(INK)
    .text(
      text(
        'Os registros foram feitos pelos responsáveis pelo imóvel no Zelo. Cerca de 48 horas depois de criado, cada registro é selado: o Zelo calcula uma impressão digital SHA-256 do conteúdo, das fotos e notas anexadas e do selo do registro anterior. A partir daí, o registro não pode ser editado nem apagado, apenas anulado com justificativa, que também aparece aqui. Nota ou recibo juntado depois do selo fica à parte, marcado como complementar, sem entrar na impressão digital. Como cada selo depende do anterior, mudar um registro antigo quebraria todos os seguintes.',
      ),
      { width: pageWidth, lineGap: 1.5 },
    );
  doc.moveDown(0.6);
  doc.font('Helvetica-Bold').fontSize(9).fillColor(INK).text('Selo do último registro deste dossiê:');
  doc.font('Courier').fontSize(8).fillColor(MUTED).text(d.headHash ?? '(nenhum registro selado)', { width: pageWidth });
  doc.moveDown(0.6);
  doc
    .font('Helvetica')
    .fontSize(9.5)
    .fillColor(INK)
    .text(
      text(
        'Documentos, equipamentos, solicitações, plano de manutenção, fotos e passagens de proprietário não têm selo próprio. Por isso, na emissão, o Zelo guardou uma fotografia deles, com a impressão digital SHA-256 de cada arquivo, e calculou a impressão digital da fotografia inteira:',
      ),
      { width: pageWidth, lineGap: 1.5 },
    );
  doc.moveDown(0.3);
  doc.font('Courier').fontSize(8).fillColor(MUTED).text(d.manifestHash, { width: pageWidth });
  doc.moveDown(0.6);
  note(
    'O selo comprova que os registros não foram alterados depois de selados; ele não atesta, por si só, que os serviços foram executados como descrito. Para isso, confira as notas fiscais e os contatos dos prestadores. Datas previstas, orçamentos e solicitações em andamento são informações de planejamento, não serviços realizados.',
  );

  // -------------------------------------------------------------------------
  // Índice
  // -------------------------------------------------------------------------
  doc.switchToPage(tocPage);
  doc.y = doc.page.margins.top;
  doc.font('Helvetica-Bold').fontSize(8.5).fillColor(BRAND).text('ÍNDICE', MARGIN, doc.y, { characterSpacing: 1.2 });
  doc.moveDown(0.3).font('Helvetica-Bold').fontSize(20).fillColor(INK).text('Conteúdo deste dossiê', { width: pageWidth });
  doc.moveDown(0.7);
  rule(BRAND, 1.2, 60);
  doc.moveDown(1.2);
  for (const entry of toc) {
    const y = doc.y;
    const label = text(`${String(entry.num).padStart(2, '0')}   ${entry.title}`);
    const page = String(entry.page + 1);
    doc.font('Helvetica').fontSize(11.5).fillColor(INK);
    const labelW = doc.widthOfString(label);
    const pageW = doc.widthOfString(page);
    doc.text(label, MARGIN, y, { goTo: `secao-${entry.num}`, lineBreak: false });
    doc.text(page, MARGIN + pageWidth - pageW, y, { goTo: `secao-${entry.num}`, lineBreak: false });
    // Linha pontilhada entre o título e a página.
    doc
      .moveTo(MARGIN + labelW + 8, y + 10)
      .lineTo(MARGIN + pageWidth - pageW - 8, y + 10)
      .dash(1, { space: 3 })
      .lineWidth(0.6)
      .strokeColor(LINE)
      .stroke()
      .undash();
    doc.y = y + 24;
  }
  doc.moveDown(1.5);
  doc.font('Helvetica-Bold').fontSize(10).fillColor(INK).text('Sobre esta emissão', MARGIN, doc.y, { width: pageWidth });
  doc.moveDown(0.4);
  // Fotos que o PDF não conseguiu desenhar contam como não incluídas.
  const shownPhotos = d.photos.length - (leftOut.unreadable - d.photosLeftOut.unreadable);
  const leftOutNote = photosLeftOutNote(leftOut, d.maxPhotos, 'nos serviços do Histórico');
  const scope = [
    `Código de verificação ${formatDossierCode(d.code)}, emitido em ${brDateTime(d.createdAt)}.`,
    d.includeCosts ? 'Inclui os valores dos serviços, dos orçamentos aprovados e das reformas.' : 'Não inclui valores.',
    m.identity ? 'Inclui endereço e dados de registro.' : 'Não inclui endereço nem dados de registro.',
    openIncluded ? 'Inclui as solicitações em andamento, sem valores.' : 'Não inclui as solicitações em andamento.',
    [shownPhotos ? `Inclui ${plural(shownPhotos, 'foto', 'fotos')} dos serviços.` : 'Sem fotos dos serviços.', leftOutNote].filter(Boolean).join(' '),
    d.allowFiles ? 'Os arquivos podem ser abertos na página de verificação.' : 'Os arquivos não foram liberados para quem recebe o link.',
  ];
  doc.font('Helvetica').fontSize(9.5).fillColor(MUTED).list(scope.map(text), MARGIN, doc.y, {
    width: pageWidth,
    bulletRadius: 1.5,
    textIndent: 10,
    lineGap: 2,
  });

  // Cabeçalho e rodapé em todas as páginas, menos na capa.
  const range = doc.bufferedPageRange();
  for (let i = range.start; i < range.start + range.count; i++) {
    doc.switchToPage(i);
    const saved = doc.page.margins.bottom;
    doc.page.margins.bottom = 0;
    if (i > range.start) {
      doc
        .font('Helvetica-Bold')
        .fontSize(7.5)
        .fillColor(BRAND)
        .text('ZELO · DOSSIÊ DIGITAL DO IMÓVEL', MARGIN, 30, { width: pageWidth / 2, lineBreak: false, characterSpacing: 0.6 });
      doc
        .font('Helvetica')
        .fontSize(7.5)
        .fillColor(MUTED)
        .text(text(d.property.name), MARGIN + pageWidth / 2, 30, { width: pageWidth / 2, align: 'right', lineBreak: false });
      doc.moveTo(MARGIN, 42).lineTo(MARGIN + pageWidth, 42).lineWidth(0.5).strokeColor(LINE).stroke();
    }
    doc
      .font('Helvetica')
      .fontSize(7.5)
      .fillColor(MUTED)
      .text(
        text(`Dossiê ${formatDossierCode(d.code)} · emitido em ${brDay(d.createdAt)} · página ${i + 1} de ${range.count}`),
        MARGIN,
        doc.page.height - MARGIN + 10,
        { width: pageWidth, align: 'center', lineBreak: false },
      );
    doc.page.margins.bottom = saved;
  }

  doc.end();
  return done;
}
