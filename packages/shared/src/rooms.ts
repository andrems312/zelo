import { z } from 'zod';
import type { FeatureKey, PropertyKind } from './catalog';
import type { IsoDate } from './dates';
import { optionalText, patchSchema } from './properties';

/**
 * Ambientes do imóvel (cozinha, banheiro social, área de serviço...). Organizam equipamentos,
 * serviços e solicitações por lugar: "tudo que já foi feito no banheiro da suíte".
 */
export const ROOM_KINDS = {
  living: 'Sala',
  kitchen: 'Cozinha',
  bedroom: 'Quarto',
  bathroom: 'Banheiro',
  laundry: 'Área de serviço',
  balcony: 'Varanda',
  office: 'Escritório',
  garage: 'Garagem',
  outdoor: 'Área externa e jardim',
  roof: 'Telhado e fachada',
  technical: 'Área técnica',
  /** Áreas comuns do edifício. */
  hall: 'Portaria, hall e circulação',
  leisure: 'Lazer (salão, piscina, academia)',
  other: 'Outro',
} as const;
export type RoomKind = keyof typeof ROOM_KINDS;
export const roomKindEnum = z.enum(Object.keys(ROOM_KINDS) as [RoomKind, ...RoomKind[]], {
  error: 'Escolha o tipo de ambiente.',
});

export const MAX_ROOMS_PER_PROPERTY = 60;

export const roomInput = z.object({
  name: z
    .string({ error: 'Dê um nome ao ambiente.' })
    .trim()
    .min(2, 'Use pelo menos 2 caracteres.')
    .max(60, 'Use no máximo 60 caracteres.'),
  kind: roomKindEnum.default('other'),
  floor: optionalText(30, 'Andar longo demais.'),
  notes: optionalText(1000, 'Observação longa demais.'),
});
export type RoomInput = z.input<typeof roomInput>;
export const updateRoomInput = patchSchema(roomInput);

/** Criar de uma vez vários ambientes sugeridos (os que já existem com o mesmo nome são pulados). */
export const createRoomsInput = z.object({
  rooms: z
    .array(z.object({ name: roomInput.shape.name, kind: roomKindEnum }))
    .min(1, 'Escolha pelo menos um ambiente.')
    .max(MAX_ROOMS_PER_PROPERTY),
});
export type CreateRoomsInput = z.input<typeof createRoomsInput>;

export const reorderRoomsInput = z.object({ ids: z.array(z.uuid()).max(MAX_ROOMS_PER_PROPERTY) });

export interface Room {
  id: string;
  propertyId: string;
  name: string;
  kind: RoomKind;
  floor: string | null;
  notes: string | null;
  position: number;
  /** Só itens ativos: equipamentos em uso, serviços não anulados, solicitações abertas. */
  counts: { equipment: number; records: number; openIssues: number };
  lastServiceOn: IsoDate | null;
}

/** Referência curta usada em equipamentos, serviços e solicitações. */
export interface RoomRef {
  id: string;
  name: string;
}

export interface SuggestedRoom {
  name: string;
  kind: RoomKind;
}

/** Ponto de partida para quem cadastra o imóvel: a pessoa escolhe quais ficam. */
export function suggestedRooms(kind: PropertyKind, features: readonly FeatureKey[] = []): SuggestedRoom[] {
  const has = (f: FeatureKey) => features.includes(f);
  if (kind === 'building') {
    const common: SuggestedRoom[] = [
      { name: 'Portaria e hall', kind: 'hall' },
      { name: 'Escadas e corredores', kind: 'hall' },
      { name: 'Garagem', kind: 'garage' },
      { name: 'Salão de festas', kind: 'leisure' },
      { name: 'Casa de máquinas e bombas', kind: 'technical' },
    ];
    if (has('water_reservoirs')) common.push({ name: 'Barrilete e reservatórios', kind: 'technical' });
    if (has('roof') || has('facade')) common.push({ name: 'Cobertura e fachada', kind: 'roof' });
    if (has('pool')) common.push({ name: 'Piscina', kind: 'leisure' });
    if (has('garden')) common.push({ name: 'Jardins', kind: 'outdoor' });
    return common;
  }
  const rooms: SuggestedRoom[] = [
    { name: 'Sala', kind: 'living' },
    { name: 'Cozinha', kind: 'kitchen' },
    { name: 'Área de serviço', kind: 'laundry' },
    { name: 'Quarto', kind: 'bedroom' },
    { name: 'Banheiro social', kind: 'bathroom' },
    { name: 'Varanda', kind: 'balcony' },
  ];
  if (kind === 'house') {
    rooms.push({ name: 'Garagem', kind: 'garage' }, { name: 'Quintal e jardim', kind: 'outdoor' });
    if (has('roof') || has('facade')) rooms.push({ name: 'Telhado e fachada', kind: 'roof' });
  }
  if (has('water_tank') || has('pressure_pump') || has('solar_heater')) {
    rooms.push({ name: kind === 'house' ? 'Caixa d’água e área técnica' : 'Área técnica', kind: 'technical' });
  }
  return rooms;
}

/** Ordem sugerida na hora de escolher: por posição, depois por nome. */
export function sortRooms<T extends Pick<Room, 'position' | 'name'>>(rooms: T[]): T[] {
  return [...rooms].sort((a, b) => a.position - b.position || a.name.localeCompare(b.name, 'pt-BR'));
}

/** O tipo do ambiente só quando acrescenta algo ao nome ("Banheiro da suíte · Banheiro"; "Sala", não "Sala · Sala"). */
export function roomKindNote(name: string, kind: string): string | null {
  const label = (ROOM_KINDS as Record<string, string>)[kind] ?? 'Outro';
  return name.trim().toLowerCase() === label.toLowerCase() ? null : label;
}
