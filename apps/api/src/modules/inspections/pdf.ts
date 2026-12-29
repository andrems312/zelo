import { photosLeftOutNote, type PhotosLeftOut } from '../../lib/photos-left-out';
import PDFDocument from 'pdfkit';
import {
  formatAddress,
  INSPECTION_KINDS,
  ITEM_CONDITIONS,
  RISK_DESCRIPTION,
  RISK_LEVELS,
  type InspectionDetail,
  type PropertyIdentity,
  type RiskLevel,
} from '@zelo/shared';
import { pdfText } from '../dossiers/pdf';

const BRAND = '#1a5c4c';
const INK = '#1c1917';
const MUTED = '#57534e';
const LINE = '#d6d3d1';
const DANGER = '#b42318';
const WARN = '#b54708';
const RISK_COLOR: Record<RiskLevel, string> = { critical: DANGER, medium: WARN, minimal: MUTED };
const RISK_ORDER: RiskLevel[] = ['critical', 'medium', 'minimal'];
const MARGIN = 50;

export interface InspectionPdfData {
  inspection: InspectionDetail;
  propertyName: string;
  identity: PropertyIdentity;
  place: string;
  /** Fotos já lidas do armazenamento (JPEG e PNG), por id do anexo. */
  photos: Map<string, Buffer>;
  /** Fotos dos itens que não entraram, e por quê (avisado no PDF). */
  photosLeftOut: PhotosLeftOut;
  maxPhotos: number;
  generatedAt: Date;
}

function brDate(iso: string | null | undefined) {
  if (!iso) return '—';
  const [y, m, d] = iso.slice(0, 10).split('-');
  return `${d}/${m}/${y}`;
}

function brDateTime(date: Date) {
  return new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeStyle: 'short', timeZone: 'America/Sao_Paulo' }).format(date);
}

/** O laudo da vistoria: ambiente por ambiente, com o estado de cada item, as fotos e a impressão digital. */
export async function renderInspectionPdf(d: InspectionPdfData): Promise<Buffer> {
  const i = d.inspection;
  const technical = i.kind === 'technical';
  const title = technical ? 'Laudo de inspeção técnica' : `Vistoria de ${INSPECTION_KINDS[i.kind].toLowerCase()}`;
  const doc = new PDFDocument({
    size: 'A4',
    margins: { top: MARGIN, bottom: MARGIN + 24, left: MARGIN, right: MARGIN },
    bufferPages: true,
    info: { Title: pdfText(`${title} — ${d.propertyName}`), Author: 'Zelo', CreationDate: d.generatedAt },
  });
  const chunks: Buffer[] = [];
  doc.on('data', (c: Buffer) => chunks.push(c));
  const done = new Promise<Buffer>((resolve, reject) => {
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
  });
  const width = doc.page.width - MARGIN * 2;
  const bottom = () => doc.page.height - doc.page.margins.bottom;
  const ensure = (h: number) => {
    if (doc.y + h > bottom()) doc.addPage();
  };
  const t = (v: string | null | undefined) => pdfText(v);

  // Cabeçalho
  doc.font('Helvetica-Bold').fontSize(11).fillColor(BRAND).text('Zelo', MARGIN, MARGIN);
  doc.moveDown(0.6);
  doc.font('Helvetica-Bold').fontSize(20).fillColor(INK).text(t(title));
  doc.font('Helvetica').fontSize(11).fillColor(MUTED).text(t(d.propertyName));
  const address = formatAddress(d.identity);
  if (address || d.place) doc.fontSize(9.5).text(t([address, d.place].filter(Boolean).join(' · ')));
  doc.moveDown(0.8);

  const rc = i.riskCounts;
  const leftOutBefore = d.photosLeftOut.format + d.photosLeftOut.limit + d.photosLeftOut.unreadable;
  const photoFact = leftOutBefore ? `${i.photoCount} (${i.photoCount - leftOutBefore} neste PDF)` : String(i.photoCount);
  const leftOut = { ...d.photosLeftOut };
  const facts: [string, string][] = technical
    ? [
        ['Data da inspeção', brDate(i.performedOn)],
        ['Responsável técnico', i.inspectorName ?? '—'],
        ['Registro profissional', i.technicalRegistry ?? '—'],
        ['ART ou RRT', i.artNumber ?? '—'],
        ['Problemas por risco', `${rc.critical} crítico, ${rc.medium} médio, ${rc.minimal} mínimo`],
        ['Finalizado em', i.finalizedAt ? brDateTime(new Date(i.finalizedAt)) : 'ainda não finalizado'],
      ]
    : [
        ['Data da vistoria', brDate(i.performedOn)],
        ['Vistoriador', i.inspectorName ?? '—'],
        ['Inquilino', i.tenantName ?? '—'],
        ['Itens', `${i.itemCount} (${i.problemCount} com problema)`],
        ['Fotos', photoFact],
        ['Finalizada em', i.finalizedAt ? brDateTime(new Date(i.finalizedAt)) : 'ainda não finalizada'],
      ];
  const colW = width / 2;
  facts.forEach(([label, value], idx) => {
    const x = MARGIN + (idx % 2) * colW;
    const y = doc.y;
    doc
      .font('Helvetica')
      .fontSize(8.5)
      .fillColor(MUTED)
      .text(t(label), x, y, { width: colW - 10 });
    doc
      .font('Helvetica-Bold')
      .fontSize(10)
      .fillColor(INK)
      .text(t(value), x, doc.y, { width: colW - 10 });
    if (idx % 2 === 0) doc.y = y;
    else doc.moveDown(0.5);
  });
  doc.x = MARGIN;
  if (i.notes) {
    doc.moveDown(0.4);
    doc.font('Helvetica').fontSize(9.5).fillColor(INK).text(t(i.notes), { width });
  }

  // Laudo: a legenda dos riscos e o resumo dos problemas, do mais grave para o mais leve.
  if (technical) {
    ensure(90);
    doc.moveDown(1);
    doc.font('Helvetica-Bold').fontSize(12).fillColor(INK).text('Classificação de risco', MARGIN, doc.y, { width });
    doc.moveDown(0.2);
    for (const level of RISK_ORDER) {
      doc
        .font('Helvetica-Bold')
        .fontSize(9)
        .fillColor(RISK_COLOR[level])
        .text(`${RISK_LEVELS[level]}: `, MARGIN, doc.y, { continued: true, width })
        .font('Helvetica')
        .fillColor(MUTED)
        .text(t(RISK_DESCRIPTION[level]));
    }
    const problems = RISK_ORDER.flatMap((level) => i.items.filter((it) => it.risk === level));
    ensure(50);
    doc.moveDown(0.8);
    doc.font('Helvetica-Bold').fontSize(12).fillColor(INK).text('Resumo dos problemas', MARGIN, doc.y, { width });
    doc.moveDown(0.3);
    if (!problems.length) {
      doc.font('Helvetica').fontSize(9.5).fillColor(MUTED).text('Nenhum problema apontado.', { width });
    }
    for (const it of problems) {
      const text = t(`${it.label} (${it.roomName})${it.notes ? ` — ${it.notes}` : ''}`);
      doc.font('Helvetica').fontSize(9.5);
      const h = doc.heightOfString(text, { width: width - 70 }) + 5;
      ensure(h);
      const y = doc.y;
      doc.font('Helvetica-Bold').fillColor(RISK_COLOR[it.risk!]).text(RISK_LEVELS[it.risk!], MARGIN, y, { width: 64 });
      doc
        .font('Helvetica')
        .fillColor(INK)
        .text(text, MARGIN + 70, y, { width: width - 70 });
      doc.y = Math.max(doc.y, y + h);
    }
    doc.x = MARGIN;
  }

  // Ambientes
  const rooms: { name: string; items: InspectionDetail['items'] }[] = [];
  for (const item of i.items) {
    const last = rooms.at(-1);
    if (last && last.name === item.roomName) last.items.push(item);
    else rooms.push({ name: item.roomName, items: [item] });
  }
  const cols = { item: width * 0.32, state: width * 0.18, notes: width * 0.5 };
  for (const room of rooms) {
    ensure(70);
    doc.moveDown(1);
    doc.font('Helvetica-Bold').fontSize(13).fillColor(BRAND).text(t(room.name), MARGIN, doc.y, { width });
    doc
      .moveTo(MARGIN, doc.y + 2)
      .lineTo(MARGIN + width, doc.y + 2)
      .strokeColor(LINE)
      .lineWidth(0.8)
      .stroke();
    doc.moveDown(0.4);
    for (const item of room.items) {
      const notes = t(item.notes) || '—';
      doc.font('Helvetica').fontSize(9.5);
      const h = Math.max(doc.heightOfString(t(item.label), { width: cols.item - 6 }), doc.heightOfString(notes, { width: cols.notes })) + 8;
      ensure(h);
      const y = doc.y;
      const problem = item.condition === 'damaged' || item.condition === 'missing';
      const color = item.risk ? RISK_COLOR[item.risk] : problem ? DANGER : INK;
      const state = item.condition ? ITEM_CONDITIONS[item.condition] : 'Não avaliado';
      doc.fillColor(INK).text(t(item.label), MARGIN, y, { width: cols.item - 6 });
      doc
        .font('Helvetica-Bold')
        .fillColor(color)
        .text(item.risk ? `${state} · ${RISK_LEVELS[item.risk]}` : state, MARGIN + cols.item, y, { width: cols.state - 6 });
      doc
        .font('Helvetica')
        .fillColor(MUTED)
        .text(notes, MARGIN + cols.item + cols.state, y, { width: cols.notes });
      doc.y = y + h;
      doc
        .moveTo(MARGIN, doc.y - 4)
        .lineTo(MARGIN + width, doc.y - 4)
        .strokeColor('#f0efee')
        .lineWidth(0.5)
        .stroke();
    }

    // Fotos do ambiente, três por linha, com o item na legenda.
    const photos = room.items.flatMap((item) =>
      item.attachments.filter((a) => d.photos.has(a.id)).map((a) => ({ data: d.photos.get(a.id)!, caption: item.label })),
    );
    if (photos.length) {
      const per = 3;
      const gap = 10;
      const cell = (width - gap * (per - 1)) / per;
      const imgH = cell * 0.75;
      doc.moveDown(0.4);
      let col = 0;
      let rowY = doc.y;
      for (const photo of photos) {
        if (col === 0 && rowY + imgH + 22 > bottom()) {
          doc.addPage();
          rowY = doc.y;
        }
        const x = MARGIN + col * (cell + gap);
        try {
          doc.image(photo.data, x, rowY, { fit: [cell, imgH], align: 'center', valign: 'center' });
        } catch {
          leftOut.unreadable++;
          doc.rect(x, rowY, cell, imgH).fill('#f5f5f4');
        }
        doc
          .font('Helvetica')
          .fontSize(8)
          .fillColor(MUTED)
          .text(t(photo.caption), x, rowY + imgH + 3, { width: cell, height: 12, ellipsis: true });
        col++;
        if (col === per) {
          col = 0;
          rowY += imgH + 20;
        }
      }
      doc.y = col === 0 ? rowY : rowY + imgH + 20;
      doc.x = MARGIN;
    }
  }

  // Foto que ficou de fora precisa de aviso: sem ele, o PDF daria a entender que não havia foto.
  const note = photosLeftOutNote(leftOut, d.maxPhotos, 'no item da vistoria, e entra na impressão digital');
  if (note) {
    ensure(40);
    doc.moveDown(0.8);
    doc.font('Helvetica').fontSize(9).fillColor(WARN).text(t(note), MARGIN, doc.y, { width });
  }

  if (technical) {
    // Laudo: a assinatura do responsável técnico, com o registro.
    ensure(120);
    doc.moveDown(1.5);
    doc
      .font('Helvetica')
      .fontSize(9)
      .fillColor(MUTED)
      .text(
        'A classificação de risco segue o critério de inspeção predial (crítico, médio e mínimo) e é do responsável técnico que assina este laudo.',
        MARGIN,
        doc.y,
        { width },
      );
    doc.moveDown(3);
    const sigW = width / 2;
    const x = MARGIN + (width - sigW) / 2;
    const sigY = doc.y;
    doc
      .moveTo(x, sigY)
      .lineTo(x + sigW, sigY)
      .strokeColor(INK)
      .lineWidth(0.6)
      .stroke();
    doc
      .font('Helvetica')
      .fontSize(8.5)
      .fillColor(MUTED)
      .text(t([i.inspectorName ?? 'Responsável técnico', i.technicalRegistry].filter(Boolean).join(' · ')), x, sigY + 4, {
        width: sigW,
        align: 'center',
      });
  }

  // Ciência e assinaturas
  if (!technical) {
    ensure(150);
    doc.moveDown(1.5);
    doc.font('Helvetica-Bold').fontSize(12).fillColor(INK).text('Ciência', MARGIN, doc.y, { width });
    doc.moveDown(0.3);
    doc
      .font('Helvetica')
      .fontSize(9.5)
      .fillColor(MUTED)
      .text(
        i.tenantAck
          ? t(
              `${i.tenantAck.name ?? 'O inquilino'} deu ciência no Zelo em ${brDateTime(new Date(i.tenantAck.at))}.${i.tenantAck.note ? ` Ressalvas: ${i.tenantAck.note}` : ''}`,
            )
          : 'O inquilino ainda não deu ciência desta vistoria no Zelo.',
        { width },
      );
    doc.moveDown(2.5);
    const sigW = (width - 40) / 2;
    const sigY = doc.y;
    for (const [idx, label] of ['Proprietário ou representante', 'Inquilino'].entries()) {
      const x = MARGIN + idx * (sigW + 40);
      doc
        .moveTo(x, sigY)
        .lineTo(x + sigW, sigY)
        .strokeColor(INK)
        .lineWidth(0.6)
        .stroke();
      doc
        .font('Helvetica')
        .fontSize(8.5)
        .fillColor(MUTED)
        .text(label, x, sigY + 4, { width: sigW, align: 'center' });
    }
  }

  // Rodapé: impressão digital em todas as páginas.
  const range = doc.bufferedPageRange();
  for (let p = range.start; p < range.start + range.count; p++) {
    doc.switchToPage(p);
    const y = doc.page.height - MARGIN + 2;
    doc.page.margins.bottom = 0;
    doc
      .font('Helvetica')
      .fontSize(7.5)
      .fillColor(MUTED)
      .text(
        i.fingerprint
          ? `Impressão digital (SHA-256): ${i.fingerprint}`
          : technical
            ? 'Rascunho: sem impressão digital até o laudo ser finalizado.'
            : 'Rascunho: sem impressão digital até a vistoria ser finalizada.',
        MARGIN,
        y,
        { width: width - 60, lineBreak: false },
      );
    doc.text(`${p - range.start + 1}/${range.count}`, MARGIN + width - 50, y, { width: 50, align: 'right', lineBreak: false });
  }
  doc.end();
  return done;
}
