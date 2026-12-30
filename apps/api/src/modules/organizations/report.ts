import PDFDocument from 'pdfkit';
import { and, asc, desc, eq, gte, inArray, isNotNull, isNull, lte, or, sql } from 'drizzle-orm';
import {
  ACTIVE_ISSUE_STATUSES,
  addDays,
  can,
  DOCUMENT_TYPES,
  HEALTH_AREA_LABELS,
  HEALTH_RULES_VERSION,
  ISSUE_PRIORITIES,
  ISSUE_STATUSES,
  monthRange,
  trimSnapshot,
  worsenedAreas,
  type DocumentType,
  type HealthArea,
  type HealthLevel,
  type HealthMetrics,
  type IsoDate,
  type IssuePriority,
  type IssueStatus,
  type MemberRole,
  type MonthlyReport,
} from '@zelo/shared';
import type { Db } from '../../db/client';
import {
  buildingHealthSnapshots,
  buildingMeetings,
  buildingUnits,
  issues,
  properties,
  propertyDocuments,
  serviceRecords,
} from '../../db/schema';
import { AppError } from '../../lib/errors';
import { snapshotBuilding } from '../buildings/history';
import { pdfText } from '../dossiers/pdf';

type Levels = Partial<Record<HealthArea, HealthLevel>>;
const TZ = 'America/Sao_Paulo';

/**
 * O relatório do mês do edifício. A saúde vem só dos retratos semanais guardados (nunca
 * editados), com a regra de hoje; o resto, do próprio edifício. Cada parte respeita o papel de
 * quem gera: sem a permissão, a parte vem null. Nada das unidades além do nome, como a gestão já vê.
 */
export async function monthlyReport(
  db: Db,
  buildingId: string,
  role: MemberRole,
  month: string,
  who: { name: string; organizationName: string | null },
  today: IsoDate,
): Promise<MonthlyReport> {
  const { from, to } = monthRange(month);
  if (from > today) throw new AppError('VALIDATION_ERROR', 'Esse mês ainda não começou.', { month: 'Escolha um mês até o atual.' });
  const building = (await db.query.properties.findFirst({ where: eq(properties.id, buildingId) }))!;
  const until = to < today ? to : today;
  if (until === today) await snapshotBuilding(db, buildingId);

  const show = { issues: can(role, 'issues.view'), documents: can(role, 'documents.view'), inspections: can(role, 'inspections.view') };
  const rows = await db
    .select()
    .from(buildingHealthSnapshots)
    .where(
      and(
        eq(buildingHealthSnapshots.propertyId, buildingId),
        gte(buildingHealthSnapshots.periodStart, addDays(from, -6)),
        lte(buildingHealthSnapshots.periodStart, to),
        eq(buildingHealthSnapshots.rulesVersion, HEALTH_RULES_VERSION),
      ),
    )
    .orderBy(asc(buildingHealthSnapshots.periodStart));
  const snaps = rows.map((r) =>
    trimSnapshot(
      {
        periodStart: r.periodStart,
        takenAt: r.takenAt.toISOString(),
        rulesVersion: r.rulesVersion,
        levels: r.levels as Levels,
        metrics: r.metrics as unknown as HealthMetrics,
      },
      show,
    ),
  );
  const start = snaps[0] ?? null;
  const end = snaps.at(-1) ?? null;
  const pick = (s: typeof start) =>
    s ? { periodStart: s.periodStart, levels: s.levels, metrics: s.metrics as unknown as Record<string, number | null> } : null;

  const services = can(role, 'records.view')
    ? (
        await db
          .select({ title: serviceRecords.title, performedOn: serviceRecords.performedOn, sealSeq: serviceRecords.sealSeq })
          .from(serviceRecords)
          .where(
            and(
              eq(serviceRecords.propertyId, buildingId),
              isNull(serviceRecords.voidedAt),
              gte(serviceRecords.performedOn, from),
              lte(serviceRecords.performedOn, to),
            ),
          )
          .orderBy(asc(serviceRecords.performedOn))
          .limit(200)
      ).map((s) => ({ title: s.title, performedOn: s.performedOn, sealed: s.sealSeq !== null }))
    : null;

  let issueReport: MonthlyReport['issues'] = null;
  if (show.issues) {
    const resolvedDay = sql<string>`(${issues.resolvedAt} at time zone ${TZ})::date`;
    const openedInMonth = and(gte(issues.requestedOn, from), lte(issues.requestedOn, to));
    const openAtEnd = and(
      lte(issues.requestedOn, to),
      or(inArray(issues.status, [...ACTIVE_ISSUE_STATUSES]), and(isNotNull(issues.resolvedAt), sql`${resolvedDay} > ${to}`)),
    );
    const base = eq(issues.propertyId, buildingId);
    const [opened, closed, open] = await Promise.all([
      db.$count(issues, and(base, openedInMonth)),
      db.$count(issues, and(base, isNotNull(issues.resolvedAt), sql`${resolvedDay} between ${from} and ${to}`)),
      db.$count(issues, and(base, openAtEnd)),
    ]);
    const list = await db
      .select({
        title: issues.title,
        status: issues.status,
        priority: issues.priority,
        requestedOn: issues.requestedOn,
        unitName: buildingUnits.label,
      })
      .from(issues)
      .leftJoin(buildingUnits, eq(buildingUnits.id, issues.buildingUnitId))
      .where(and(base, or(openedInMonth, openAtEnd)))
      .orderBy(sql`case ${issues.priority} when 'high' then 0 else 1 end`, asc(issues.requestedOn))
      .limit(40);
    issueReport = {
      opened,
      closed,
      openAtEnd: open,
      list: list.map((i) => ({ ...i, status: i.status as IssueStatus, priority: i.priority as IssuePriority })),
    };
  }

  const documents = show.documents
    ? (
        await db
          .select({ title: propertyDocuments.title, type: propertyDocuments.type, expiresOn: propertyDocuments.expiresOn })
          .from(propertyDocuments)
          .where(
            and(
              eq(propertyDocuments.propertyId, buildingId),
              isNull(propertyDocuments.archivedAt),
              isNotNull(propertyDocuments.expiresOn),
              lte(propertyDocuments.expiresOn, addDays(until, 90)),
            ),
          )
          .orderBy(asc(propertyDocuments.expiresOn))
          .limit(50)
      ).map((d) => ({ title: d.title, type: d.type, expiresOn: d.expiresOn!, expired: d.expiresOn! < until }))
    : null;

  const meetings = show.documents
    ? (
        await db
          .select({ title: buildingMeetings.title, heldOn: buildingMeetings.heldOn, decisions: buildingMeetings.decisions })
          .from(buildingMeetings)
          .where(and(eq(buildingMeetings.propertyId, buildingId), gte(buildingMeetings.heldOn, from), lte(buildingMeetings.heldOn, to)))
          .orderBy(desc(buildingMeetings.heldOn))
      ).map((m) => ({ title: m.title, heldOn: m.heldOn, decisions: m.decisions.length }))
    : null;

  return {
    building: { id: building.id, name: building.name, city: building.city, state: building.state },
    month,
    from,
    to,
    generatedAt: new Date().toISOString(),
    generatedByName: who.name,
    organizationName: who.organizationName,
    weeks: snaps.map((s) => ({ periodStart: s.periodStart, levels: s.levels })),
    start: pick(start),
    end: pick(end),
    worsened: start && end && start !== end ? worsenedAreas(start.levels, end.levels) : [],
    improved: start && end && start !== end ? worsenedAreas(end.levels, start.levels) : [],
    services,
    issues: issueReport,
    documents,
    meetings,
  };
}

const BRAND = '#1a5c4c';
const INK = '#1c1917';
const MUTED = '#57534e';
const LINE = '#d6d3d1';
const LEVEL_TEXT: Record<HealthLevel, string> = { ok: 'Em dia', attention: 'Atenção', urgent: 'Prioridade', empty: 'Sem dados' };
const LEVEL_COLOR: Record<HealthLevel, string> = { ok: '#1a7f4b', attention: '#b54708', urgent: '#b42318', empty: '#a8a29e' };
const MARGIN = 50;
const MONTHS = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];

function br(iso: string) {
  const [y, m, d] = iso.slice(0, 10).split('-');
  return `${d}/${m}/${y}`;
}
export function monthLabel(month: string) {
  const [y, m] = month.split('-');
  return `${MONTHS[Number(m) - 1]} de ${y}`;
}

export async function renderMonthlyReportPdf(r: MonthlyReport): Promise<Buffer> {
  const doc = new PDFDocument({
    size: 'A4',
    margins: { top: MARGIN, bottom: MARGIN + 24, left: MARGIN, right: MARGIN },
    bufferPages: true,
    info: { Title: pdfText(`Relatório mensal — ${r.building.name} — ${monthLabel(r.month)}`), Author: 'Zelo' },
  });
  const chunks: Buffer[] = [];
  doc.on('data', (c: Buffer) => chunks.push(c));
  const done = new Promise<Buffer>((resolve, reject) => {
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
  });
  const t = (v: string | null | undefined) => pdfText(v);
  const width = doc.page.width - MARGIN * 2;
  const ensure = (h: number) => {
    if (doc.y + h > doc.page.height - doc.page.margins.bottom) doc.addPage();
  };
  const section = (title: string) => {
    ensure(60);
    doc.moveDown(1);
    doc.font('Helvetica-Bold').fontSize(13).fillColor(INK).text(t(title), MARGIN);
    doc
      .moveTo(MARGIN, doc.y + 2)
      .lineTo(MARGIN + width, doc.y + 2)
      .strokeColor(LINE)
      .lineWidth(0.6)
      .stroke();
    doc.moveDown(0.5);
  };
  const line = (text: string, color = INK) => {
    ensure(16);
    doc.font('Helvetica').fontSize(10).fillColor(color).text(t(text), MARGIN, doc.y, { width });
  };

  doc.font('Helvetica-Bold').fontSize(11).fillColor(BRAND).text('Zelo', MARGIN, MARGIN);
  doc.moveDown(0.6);
  doc.font('Helvetica-Bold').fontSize(20).fillColor(INK).text(t(`Relatório de ${monthLabel(r.month)}`));
  doc.font('Helvetica').fontSize(12).fillColor(MUTED).text(t([r.building.name, [r.building.city, r.building.state].filter(Boolean).join(' - ')].filter(Boolean).join(' · ')));
  doc
    .fontSize(9)
    .text(
      t(
        `Gerado em ${new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeStyle: 'short', timeZone: TZ }).format(new Date(r.generatedAt))} por ${r.generatedByName}${r.organizationName ? ` (${r.organizationName})` : ''}.`,
      ),
    );

  section('Saúde do edifício');
  if (!r.weeks.length) {
    line('Ainda não há retratos semanais da saúde neste mês.', MUTED);
  } else {
    const areas = (Object.keys(HEALTH_AREA_LABELS) as HealthArea[]).filter((a) => r.weeks.some((w) => w.levels[a]));
    const colW = Math.min(70, (width - 150) / r.weeks.length);
    ensure(20 + areas.length * 16);
    let y = doc.y;
    doc.font('Helvetica-Bold').fontSize(8.5).fillColor(MUTED);
    r.weeks.forEach((w, i) => doc.text(`Semana ${br(w.periodStart).slice(0, 5)}`, MARGIN + 150 + i * colW, y, { width: colW, align: 'center' }));
    y += 14;
    for (const a of areas) {
      doc.font('Helvetica').fontSize(9.5).fillColor(INK).text(t(HEALTH_AREA_LABELS[a]), MARGIN, y, { width: 148 });
      r.weeks.forEach((w, i) => {
        const level = w.levels[a];
        if (!level) return;
        doc.font('Helvetica-Bold').fontSize(8.5).fillColor(LEVEL_COLOR[level]).text(LEVEL_TEXT[level], MARGIN + 150 + i * colW, y, { width: colW, align: 'center' });
      });
      y += 16;
    }
    doc.y = y + 4;
    doc.x = MARGIN;
    if (r.worsened.length) line(`Pioraram no mês: ${r.worsened.map((a) => HEALTH_AREA_LABELS[a]).join(', ')}.`, LEVEL_COLOR.urgent);
    if (r.improved.length) line(`Melhoraram no mês: ${r.improved.map((a) => HEALTH_AREA_LABELS[a]).join(', ')}.`, LEVEL_COLOR.ok);
    if (!r.worsened.length && !r.improved.length && r.weeks.length > 1) line('Nenhuma área mudou de situação no mês.', MUTED);
    const m = r.end?.metrics;
    if (m) {
      const facts = [
        m.planOverdue != null ? `${m.planOverdue} de ${m.planTotal} tarefas do plano atrasadas` : null,
        m.issuesOpen != null ? `${m.issuesOpen} solicitações abertas (${m.issuesHighPriority} de prioridade alta)` : null,
        m.documentsExpired != null ? `${m.documentsExpired} documentos vencidos e ${m.documentsExpiring} vencendo` : null,
        m.warrantiesMaintenanceOverdue != null ? `${m.warrantiesMaintenanceOverdue} garantias com manutenção obrigatória atrasada` : null,
      ].filter(Boolean);
      if (facts.length) line(`No último retrato do mês: ${facts.join('; ')}.`, MUTED);
    }
  }

  if (r.services) {
    section(`Serviços realizados (${r.services.length})`);
    if (!r.services.length) line('Nenhum serviço registrado no mês.', MUTED);
    for (const s of r.services) line(`${br(s.performedOn)}  ${s.title}${s.sealed ? '  · selado' : ''}`);
  }

  if (r.issues) {
    section('Solicitações');
    line(`${r.issues.opened} abertas no mês · ${r.issues.closed} concluídas no mês · ${r.issues.openAtEnd} em aberto no fim do mês.`);
    doc.moveDown(0.3);
    for (const i of r.issues.list) {
      line(
        `${br(i.requestedOn)}  ${i.title}${i.unitName ? ` (${i.unitName})` : ''} · ${ISSUE_STATUSES[i.status] ?? i.status}${i.priority === 'high' ? ` · ${ISSUE_PRIORITIES.high}` : ''}`,
      );
    }
  }

  if (r.documents) {
    section('Documentos com validade');
    if (!r.documents.length) line('Nenhum documento vencido ou vencendo nos próximos 90 dias.', MUTED);
    for (const d of r.documents) {
      line(
        `${br(d.expiresOn)}  ${DOCUMENT_TYPES[d.type as DocumentType] ?? 'Documento'}: ${d.title}${d.expired ? ' · vencido' : ''}`,
        d.expired ? LEVEL_COLOR.urgent : INK,
      );
    }
  }

  if (r.meetings) {
    section('Assembleias');
    if (!r.meetings.length) line('Nenhuma assembleia registrada no mês.', MUTED);
    for (const m of r.meetings) line(`${br(m.heldOn)}  ${m.title} · ${m.decisions} ${m.decisions === 1 ? 'decisão registrada' : 'decisões registradas'}`);
  }

  section('Sobre este relatório');
  line(
    'A saúde vem dos retratos semanais que o Zelo guarda e nunca edita. As situações são avisos de organização, não laudos: prazos legais e periodicidades obrigatórias dependem de norma e da legislação local e precisam ser confirmados com profissional habilitado.',
    MUTED,
  );

  const range = doc.bufferedPageRange();
  for (let p = range.start; p < range.start + range.count; p++) {
    doc.switchToPage(p);
    const y = doc.page.height - MARGIN + 2;
    doc.page.margins.bottom = 0;
    doc.font('Helvetica').fontSize(7.5).fillColor(MUTED).text(t(`${r.building.name} · ${monthLabel(r.month)}`), MARGIN, y, { width: width - 60, lineBreak: false });
    doc.text(`${p - range.start + 1}/${range.count}`, MARGIN + width - 50, y, { width: 50, align: 'right', lineBreak: false });
  }
  doc.end();
  return done;
}
