import PDFDocument from 'pdfkit';
import QRCode from 'qrcode';
import {
  CATEGORIES,
  formatDossierCode,
  formatInterval,
  formatMoney,
  PROPERTY_KIND_LABEL,
  taskStatus,
  type Category,
  type IsoDate,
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
  records: (ServiceRecordRow & { attachmentCount: number })[];
  unsealedCount: number;
  equipment: EquipmentRow[];
  photos: { data: Buffer; caption: string }[];
  includeCosts: boolean;
  headHash: string | null;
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

const shortHash = (hash: string | null) => (hash ? `${hash.slice(0, 8)}…${hash.slice(-6)}` : '—');
const category = (key: string) => CATEGORIES[key as Category] ?? key;

export async function renderDossierPdf(d: DossierData): Promise<Buffer> {
  const doc = new PDFDocument({
    size: 'A4',
    margins: { top: MARGIN, bottom: MARGIN + 14, left: MARGIN, right: MARGIN },
    bufferPages: true,
    info: {
      Title: pdfText(`Dossiê de manutenção — ${d.property.name}`),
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

  function heading(title: string, subtitle?: string) {
    ensureSpace(80);
    doc.moveDown(0.5);
    doc.font('Helvetica-Bold').fontSize(16).fillColor(BRAND).text(text(title), MARGIN, doc.y, { width: pageWidth });
    if (subtitle) {
      doc.moveDown(0.2).font('Helvetica').fontSize(9.5).fillColor(MUTED).text(text(subtitle), { width: pageWidth });
    }
    doc.moveDown(0.6);
  }

  function rule() {
    doc.moveTo(MARGIN, doc.y).lineTo(MARGIN + pageWidth, doc.y).lineWidth(0.5).strokeColor(LINE).stroke();
  }

  /** Tabela simples: quebra de página repete o cabeçalho. */
  function table(columns: { title: string; width: number; align?: 'left' | 'right' }[], rows: string[][]) {
    const pad = 4;
    const drawHeader = () => {
      const y = doc.y;
      doc.rect(MARGIN, y, pageWidth, 18).fill('#f5f5f4');
      let x = MARGIN;
      doc.font('Helvetica-Bold').fontSize(8.5).fillColor(MUTED);
      for (const c of columns) {
        doc.text(text(c.title), x + pad, y + 5, { width: c.width - pad * 2, align: c.align ?? 'left', lineBreak: false });
        x += c.width;
      }
      doc.y = y + 18;
    };
    ensureSpace(40);
    drawHeader();
    doc.font('Helvetica').fontSize(9).fillColor(INK);
    for (const row of rows) {
      const heights = row.map((cell, i) => doc.heightOfString(text(cell), { width: columns[i]!.width - pad * 2 }));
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
        doc.text(text(cell), x + pad, y + pad, { width: c.width - pad * 2, align: c.align ?? 'left' });
        x += c.width;
      });
      doc.y = y + h;
      rule();
    }
    doc.x = MARGIN;
    doc.moveDown(0.5);
  }

  // -------------------------------------------------------------------------
  // Capa
  // -------------------------------------------------------------------------
  doc.rect(0, 0, doc.page.width, 150).fill(BRAND);
  doc.font('Helvetica-Bold').fontSize(22).fillColor('#ffffff').text('Zelo', MARGIN, 50);
  doc.font('Helvetica').fontSize(12).fillColor('#d1e7e0').text('Dossiê de manutenção do imóvel', MARGIN, 82);

  doc.font('Helvetica-Bold').fontSize(26).fillColor(INK).text(text(d.property.name), MARGIN, 190, { width: pageWidth });
  const place = [d.property.city, d.property.state].filter(Boolean).join(' / ');
  const facts = [
    PROPERTY_KIND_LABEL[d.property.kind],
    place,
    d.property.builtYear ? `construído em ${d.property.builtYear}` : null,
    d.property.handoverDate ? `entregue em ${brDate(d.property.handoverDate)}` : null,
  ].filter(Boolean);
  doc.moveDown(0.3).font('Helvetica').fontSize(12).fillColor(MUTED).text(text(facts.join(' · ')), { width: pageWidth });

  // Números principais
  const active = d.tasks.filter((t) => t.active);
  const overdue = active.filter((t) => taskStatus(t.nextDueDate, d.today) === 'overdue').length;
  const valid = d.records.filter((r) => !r.voidedAt);
  const warranties = [
    ...d.equipment.filter((e) => e.warrantyUntil && e.warrantyUntil >= d.today),
    ...valid.filter((r) => r.warrantyUntil && r.warrantyUntil >= d.today),
  ].length;
  const stats: [string, string][] = [
    [String(valid.length), valid.length === 1 ? 'serviço registrado' : 'serviços registrados'],
    [String(active.length), 'manutenções no plano'],
    [active.length ? `${Math.round(((active.length - overdue) / active.length) * 100)}%` : '—', 'do plano em dia'],
    [String(warranties), warranties === 1 ? 'garantia vigente' : 'garantias vigentes'],
  ];
  if (d.includeCosts) {
    const total = valid.reduce((sum, r) => sum + (r.costCents ?? 0), 0);
    stats[3] = [formatMoney(total), 'investidos em manutenção'];
  }
  const boxW = (pageWidth - 3 * 10) / 4;
  const boxY = doc.y + 28;
  stats.forEach(([value, label], i) => {
    const x = MARGIN + i * (boxW + 10);
    doc.roundedRect(x, boxY, boxW, 70, 6).lineWidth(0.8).strokeColor(LINE).stroke();
    doc.font('Helvetica-Bold').fontSize(value.length > 9 ? 13 : 20).fillColor(BRAND).text(text(value), x + 10, boxY + 14, {
      width: boxW - 20,
      lineBreak: false,
    });
    doc.font('Helvetica').fontSize(8.5).fillColor(MUTED).text(text(label), x + 10, boxY + 44, { width: boxW - 20 });
  });

  if (valid.length) {
    const first = valid.reduce((a, r) => (r.performedOn < a ? r.performedOn : a), valid[0]!.performedOn);
    const last = valid.reduce((a, r) => (r.performedOn > a ? r.performedOn : a), valid[0]!.performedOn);
    doc.font('Helvetica').fontSize(10).fillColor(MUTED).text(
      text(`Histórico de ${brDate(first)} a ${brDate(last)}.`),
      MARGIN,
      boxY + 88,
      { width: pageWidth },
    );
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
    .text(text(`Emitido em ${brDateTime(d.createdAt)} por ${d.generatedByName}.`), MARGIN, vY - 22, { width: pageWidth });

  // -------------------------------------------------------------------------
  // Plano de manutenção
  // -------------------------------------------------------------------------
  doc.addPage();
  heading(
    'Plano de manutenção',
    'Manutenções periódicas acompanhadas no Zelo, com base nas normas de manutenção de edificações e nos manuais dos sistemas do imóvel.',
  );
  if (active.length) {
    table(
      [
        { title: 'Manutenção', width: pageWidth * 0.4 },
        { title: 'Frequência', width: pageWidth * 0.2 },
        { title: 'Última vez', width: pageWidth * 0.2 },
        { title: 'Próxima', width: pageWidth * 0.2 },
      ],
      [...active]
        .sort((a, b) => a.nextDueDate.localeCompare(b.nextDueDate))
        .map((t) => [
          `${t.title}\n${category(t.category)}`,
          formatInterval(t.intervalValue, t.intervalUnit),
          brDate(t.lastDoneOn),
          `${brDate(t.nextDueDate)}${taskStatus(t.nextDueDate, d.today) === 'overdue' ? ' (atrasada)' : ''}`,
        ]),
    );
  } else {
    doc.font('Helvetica').fontSize(10).fillColor(MUTED).text('Nenhuma manutenção ativa no plano.');
  }

  // -------------------------------------------------------------------------
  // Histórico selado
  // -------------------------------------------------------------------------
  heading(
    'Histórico de serviços',
    `Serviços selados, na ordem em que entraram na cadeia de selos (o número é a posição de cada um).${
      d.unsealedCount
        ? ` ${d.unsealedCount} ${d.unsealedCount === 1 ? 'registro recente ainda não selado ficou' : 'registros recentes ainda não selados ficaram'} de fora.`
        : ''
    }`,
  );
  if (!d.records.length) {
    doc.font('Helvetica').fontSize(10).fillColor(MUTED).text('Ainda não há serviços selados.');
  }
  for (const r of d.records) {
    const meta = [
      category(r.category),
      r.providerName,
      d.includeCosts && r.costCents !== null ? formatMoney(r.costCents) : null,
      r.warrantyUntil ? `garantia até ${brDate(r.warrantyUntil)}` : null,
      r.attachmentCount ? `${r.attachmentCount} ${r.attachmentCount === 1 ? 'anexo' : 'anexos'}` : null,
    ].filter(Boolean);
    const description = r.description ? (r.description.length > 600 ? `${r.description.slice(0, 600)}…` : r.description) : '';
    const estimate =
      30 + (description ? doc.font('Helvetica').fontSize(9).heightOfString(text(description), { width: pageWidth - 40 }) : 0);
    ensureSpace(estimate + (r.voidedAt ? 14 : 0));

    const y = doc.y;
    doc.font('Helvetica-Bold').fontSize(9).fillColor(BRAND).text(`#${r.sealSeq}`, MARGIN, y, { width: 36 });
    doc
      .font('Helvetica-Bold')
      .fontSize(10.5)
      .fillColor(r.voidedAt ? MUTED : INK)
      .text(text(`${brDate(r.performedOn)}  ·  ${r.title}`), MARGIN + 40, y, { width: pageWidth - 40 });
    doc.font('Helvetica').fontSize(9).fillColor(MUTED).text(text(meta.join(' · ')), MARGIN + 40, doc.y + 1, {
      width: pageWidth - 40,
    });
    if (description) {
      doc.fillColor(INK).text(text(description), MARGIN + 40, doc.y + 2, { width: pageWidth - 40 });
    }
    if (r.voidedAt) {
      doc
        .font('Helvetica-Bold')
        .fillColor(DANGER)
        .text(text(`Anulado em ${brDate(r.voidedAt.toISOString())}: ${r.voidReason ?? ''}`), MARGIN + 40, doc.y + 2, {
          width: pageWidth - 40,
        });
    }
    doc
      .font('Courier')
      .fontSize(7.5)
      .fillColor(MUTED)
      .text(`selo ${shortHash(r.sealHash)} · selado em ${brDateTime(r.sealedAt!)}`, MARGIN + 40, doc.y + 2, {
        width: pageWidth - 40,
      });
    doc.moveDown(0.5);
    rule();
    doc.moveDown(0.5);
  }

  // -------------------------------------------------------------------------
  // Equipamentos e garantias
  // -------------------------------------------------------------------------
  if (d.equipment.length) {
    heading('Equipamentos e garantias');
    table(
      [
        { title: 'Equipamento', width: pageWidth * 0.36 },
        { title: 'Marca / modelo', width: pageWidth * 0.26 },
        { title: 'Instalado em', width: pageWidth * 0.18 },
        { title: 'Garantia até', width: pageWidth * 0.2 },
      ],
      d.equipment.map((e) => [
        `${e.name}${e.location ? `\n${e.location}` : ''}`,
        [e.brand, e.model].filter(Boolean).join(' ') || '—',
        brDate(e.installedOn),
        e.warrantyUntil ? `${brDate(e.warrantyUntil)}${e.warrantyUntil < d.today ? ' (vencida)' : ''}` : '—',
      ]),
    );
  }

  // -------------------------------------------------------------------------
  // Fotos
  // -------------------------------------------------------------------------
  if (d.photos.length) {
    ensureSpace(320);
    heading('Fotos dos serviços', 'Algumas das fotos anexadas aos serviços selados, das mais recentes às mais antigas.');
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
      try {
        doc.image(photo.data, x, rowY, { fit: [cellW, imgH], align: 'center', valign: 'center' });
      } catch {
        doc.rect(x, rowY, cellW, imgH).fill('#f5f5f4');
      }
      doc.font('Helvetica').fontSize(8.5).fillColor(MUTED).text(text(photo.caption), x, rowY + imgH + 4, {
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
    doc.x = MARGIN;
  }

  // -------------------------------------------------------------------------
  // Como verificar
  // -------------------------------------------------------------------------
  heading('Como este dossiê foi feito');
  doc
    .font('Helvetica')
    .fontSize(9.5)
    .fillColor(INK)
    .text(
      text(
        'Os registros foram feitos pelos responsáveis pelo imóvel no Zelo. Cerca de 48 horas depois de criado, cada registro é selado: o Zelo calcula uma impressão digital SHA-256 do conteúdo, das fotos e notas anexadas e do selo do registro anterior. A partir daí, o registro não pode ser editado nem apagado, apenas anulado com justificativa, que também aparece aqui. Como cada selo depende do anterior, mudar um registro antigo quebraria todos os seguintes.',
      ),
      { width: pageWidth },
    );
  doc.moveDown(0.6);
  doc.font('Helvetica-Bold').fontSize(9).fillColor(INK).text('Selo do último registro deste dossiê:');
  doc.font('Courier').fontSize(8).fillColor(MUTED).text(d.headHash ?? '(nenhum registro selado)', { width: pageWidth });
  doc.moveDown(0.6);
  doc
    .font('Helvetica')
    .fontSize(8.5)
    .fillColor(MUTED)
    .text(
      text(
        'O selo comprova que os registros não foram alterados depois de selados; ele não atesta, por si só, que os serviços foram executados como descrito. Para isso, confira as notas fiscais e os contatos dos prestadores.',
      ),
      { width: pageWidth },
    );

  // Rodapé em todas as páginas
  const range = doc.bufferedPageRange();
  for (let i = range.start; i < range.start + range.count; i++) {
    doc.switchToPage(i);
    const saved = doc.page.margins.bottom;
    doc.page.margins.bottom = 0;
    doc
      .font('Helvetica')
      .fontSize(7.5)
      .fillColor(MUTED)
      .text(
        text(`Zelo · Dossiê ${formatDossierCode(d.code)} · ${d.property.name} · página ${i + 1} de ${range.count}`),
        MARGIN,
        doc.page.height - MARGIN + 10,
        { width: pageWidth, align: 'center', lineBreak: false },
      );
    doc.page.margins.bottom = saved;
  }

  doc.end();
  return done;
}
