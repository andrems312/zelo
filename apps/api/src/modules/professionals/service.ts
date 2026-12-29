import { randomInt } from 'node:crypto';
import { and, asc, eq, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import {
  ACTIVE_ISSUE_STATUSES,
  addDays,
  CONNECT_CODE_ALPHABET,
  CONNECT_CODE_LENGTH,
  DUE_SOON_DAYS,
  registryLabel,
  type ClientProperty,
  type Council,
  type IsoDate,
  type MyProfessionalProfile,
  type ProfessionalCard,
  type ProfessionalClient,
  type ProfessionalProfile,
  type Profession,
} from '@zelo/shared';
import type { Db } from '../../db/client';
import {
  inspections,
  issues,
  maintenanceTasks,
  properties,
  propertyMembers,
  serviceRecords,
  users,
  type ProfessionalProfileRow,
} from '../../db/schema';
import { activeMember } from '../../lib/access';

export function generateConnectCode(): string {
  let code = '';
  for (let i = 0; i < CONNECT_CODE_LENGTH; i++) code += CONNECT_CODE_ALPHABET[randomInt(CONNECT_CODE_ALPHABET.length)];
  return code;
}

function toProfile(row: ProfessionalProfileRow): ProfessionalProfile {
  return {
    profession: row.profession as Profession,
    council: row.council as Council,
    registryNumber: row.registryNumber,
    registryState: row.registryState,
    company: row.company,
    phone: row.phone,
    specialties: row.specialties,
  };
}

export function toMyProfile(row: ProfessionalProfileRow): MyProfessionalProfile {
  return { ...toProfile(row), connectCode: row.connectCode, createdAt: row.createdAt.toISOString() };
}

export function toProfessionalCard(name: string, row: ProfessionalProfileRow): ProfessionalCard {
  const profile = toProfile(row);
  return { ...profile, name, registry: registryLabel(profile) };
}

/**
 * Os imóveis em que a pessoa entrou como profissional, agrupados pelo proprietário, com o que
 * pede atenção em cada um: tarefas atrasadas, solicitações abertas e vistorias por terminar.
 */
export async function professionalClients(db: Db, userId: string, today: IsoDate): Promise<ProfessionalClient[]> {
  const soon = addDays(today, DUE_SOON_DAYS);
  const ownerMember = alias(propertyMembers, 'owner_member');
  const ownerUser = alias(users, 'owner_user');
  const active = sql.raw(ACTIVE_ISSUE_STATUSES.map((s) => `'${s}'`).join(', '));
  const rows = await db
    .select({
      propertyId: properties.id,
      name: properties.name,
      city: properties.city,
      state: properties.state,
      since: propertyMembers.createdAt,
      ownerName: ownerUser.name,
      overdue: sql<number>`(select count(*) from ${maintenanceTasks} t where t.property_id = ${properties.id} and t.active and t.next_due_date < ${today})`.mapWith(
        Number,
      ),
      dueSoon: sql<number>`(select count(*) from ${maintenanceTasks} t where t.property_id = ${properties.id} and t.active and t.next_due_date >= ${today} and t.next_due_date <= ${soon})`.mapWith(
        Number,
      ),
      nextDueDate: sql<string | null>`(select min(t.next_due_date) from ${maintenanceTasks} t where t.property_id = ${properties.id} and t.active and t.next_due_date >= ${today})`,
      openIssues: sql<number>`(select count(*) from ${issues} i where i.property_id = ${properties.id} and i.status in (${active}))`.mapWith(Number),
      urgentIssues: sql<number>`(select count(*) from ${issues} i where i.property_id = ${properties.id} and i.status in (${active}) and i.priority = 'high')`.mapWith(
        Number,
      ),
      draftInspections: sql<number>`(select count(*) from ${inspections} x where x.property_id = ${properties.id} and x.status = 'draft')`.mapWith(Number),
      lastServiceOn: sql<string | null>`(select max(r.performed_on) from ${serviceRecords} r where r.property_id = ${properties.id} and r.voided_at is null)`,
    })
    .from(propertyMembers)
    .innerJoin(properties, eq(properties.id, propertyMembers.propertyId))
    .leftJoin(ownerMember, and(eq(ownerMember.propertyId, properties.id), eq(ownerMember.role, 'owner')))
    .leftJoin(ownerUser, eq(ownerUser.id, ownerMember.userId))
    .where(and(eq(propertyMembers.userId, userId), eq(propertyMembers.role, 'professional'), activeMember()))
    .orderBy(asc(ownerUser.name), asc(properties.name));

  const byOwner = new Map<string, ClientProperty[]>();
  for (const r of rows) {
    const key = r.ownerName ?? 'Sem proprietário';
    const list = byOwner.get(key) ?? [];
    list.push({
      propertyId: r.propertyId,
      name: r.name,
      city: r.city,
      state: r.state,
      since: r.since.toISOString(),
      overdue: r.overdue,
      dueSoon: r.dueSoon,
      nextDueDate: r.nextDueDate,
      openIssues: r.openIssues,
      urgentIssues: r.urgentIssues,
      draftInspections: r.draftInspections,
      lastServiceOn: r.lastServiceOn,
    });
    byOwner.set(key, list);
  }
  // Quem tem algo atrasado ou urgente aparece primeiro.
  const weight = (p: ClientProperty) => p.overdue * 10 + p.urgentIssues * 10 + p.openIssues;
  return [...byOwner.entries()]
    .map(([ownerName, list]) => ({ ownerName, properties: list.sort((a, b) => weight(b) - weight(a)) }))
    .sort((a, b) => weight(b.properties[0]!) - weight(a.properties[0]!) || a.ownerName.localeCompare(b.ownerName, 'pt-BR'));
}
