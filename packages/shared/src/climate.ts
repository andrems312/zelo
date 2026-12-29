import { addDays, diffDays, type IsoDate } from './dates';

/**
 * Calendário de chuvas por estado, embutido no Zelo: sem serviço externo, sem custo e sem
 * mandar a localização do imóvel para ninguém.
 *
 * É uma referência aproximada do regime de chuvas de cada região (o período em que se
 * concentra a maior parte da chuva do ano), suficiente para lembrar de calhas, telhado e
 * vedações ANTES das chuvas. Não é previsão do tempo. Onde o estado tem dois regimes
 * (litoral e sertão do Nordeste, por exemplo), vale o do litoral e a nota avisa. No Sul a
 * chuva se distribui pelo ano todo: lá não há estação a antecipar.
 */
export interface RainySeason {
  /** Mês de início e de fim, de 1 a 12 (o fim pode ser no ano seguinte). */
  start: number;
  end: number;
  note?: string;
}

const CENTER_SOUTH: RainySeason = { start: 10, end: 3 };

export const RAINY_SEASONS: Record<string, RainySeason | null> = {
  // Sudeste e Centro-Oeste: verão chuvoso, inverno seco.
  SP: CENTER_SOUTH,
  RJ: CENTER_SOUTH,
  MG: CENTER_SOUTH,
  ES: CENTER_SOUTH,
  GO: CENTER_SOUTH,
  DF: CENTER_SOUTH,
  MS: CENTER_SOUTH,
  MT: { start: 10, end: 4 },
  TO: { start: 10, end: 4 },
  // Sul: o Paraná ainda concentra no verão; Santa Catarina e Rio Grande do Sul, não.
  PR: CENTER_SOUTH,
  SC: null,
  RS: null,
  // Nordeste: litoral leste chove no outono e inverno; norte do Nordeste no verão e outono.
  BA: { start: 4, end: 7, note: 'No litoral. No interior, as chuvas vêm de novembro a março.' },
  SE: { start: 4, end: 7 },
  AL: { start: 4, end: 7 },
  PE: { start: 4, end: 7, note: 'No litoral. No sertão, as chuvas vêm de fevereiro a maio.' },
  PB: { start: 4, end: 7, note: 'No litoral. No sertão, as chuvas vêm de fevereiro a maio.' },
  RN: { start: 3, end: 7, note: 'No litoral. No sertão, as chuvas vêm de fevereiro a maio.' },
  CE: { start: 2, end: 5 },
  PI: { start: 12, end: 4 },
  MA: { start: 1, end: 6 },
  // Norte: Roraima fica no hemisfério norte e chove no meio do ano.
  PA: { start: 12, end: 5 },
  AM: { start: 12, end: 5 },
  AP: { start: 1, end: 6 },
  AC: { start: 11, end: 4 },
  RO: { start: 11, end: 4 },
  RR: { start: 4, end: 9 },
};

const MONTHS = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];

export function rainySeason(state: string | null | undefined): RainySeason | null {
  return state ? (RAINY_SEASONS[state] ?? null) : null;
}

/** "outubro a março" */
export function seasonLabel(s: RainySeason) {
  return `${MONTHS[s.start - 1]} a ${MONTHS[s.end - 1]}`;
}

function monthOf(date: IsoDate) {
  return Number(date.slice(5, 7));
}

export function inRainySeason(s: RainySeason, date: IsoDate) {
  const m = monthOf(date);
  return s.start <= s.end ? m >= s.start && m <= s.end : m >= s.start || m <= s.end;
}

const pad = (n: number) => String(n).padStart(2, '0');

/** Primeiro dia da próxima estação que ainda não começou (a em curso não conta). */
export function nextSeasonStart(s: RainySeason, today: IsoDate): IsoDate {
  const year = Number(today.slice(0, 4));
  const thisYear = `${year}-${pad(s.start)}-01`;
  return thisYear > today ? thisYear : `${year + 1}-${pad(s.start)}-01`;
}

/** Último dia da estação que começa em `start`. */
export function seasonEnd(s: RainySeason, start: IsoDate): IsoDate {
  const year = Number(start.slice(0, 4)) + (s.end < s.start ? 1 : 0);
  const firstOfNext = s.end === 12 ? `${year + 1}-01-01` : `${year}-${pad(s.end + 1)}-01`;
  return addDays(firstOfNext, -1);
}

/** Manutenções que valem mais feitas antes das chuvas (do catálogo). */
export const BEFORE_RAIN_TASKS = [
  'gutters_cleaning',
  'roof_inspection',
  'window_sealing',
  'facade_inspection',
  'facade_paint',
  'wood_frames_treatment',
  'cracks_inspection',
] as const;

const isBeforeRain = (key: string | null | undefined) => !!key && (BEFORE_RAIN_TASKS as readonly string[]).includes(key);

/** Quanto antes do início das chuvas a manutenção deveria estar feita. */
export const RAIN_PREP_LEAD_DAYS = 20;

/** Faltando até tantos dias para as chuvas, o plano mostra o preparo. */
export const RAIN_PREP_WINDOW_DAYS = 120;

/**
 * Primeira data de uma tarefa de antes das chuvas num plano novo: um pouco antes do
 * próximo início, se isso cair dentro do primeiro intervalo e não for cedo demais.
 */
export function rainAlignedDueDate(
  templateKey: string,
  intervalDays: number,
  state: string | null | undefined,
  today: IsoDate,
): IsoDate | null {
  const s = rainySeason(state);
  if (!s || !isBeforeRain(templateKey) || intervalDays < 180) return null;
  const target = addDays(nextSeasonStart(s, today), -RAIN_PREP_LEAD_DAYS);
  const days = diffDays(today, target);
  return days >= 7 && days <= intervalDays ? target : null;
}

export interface RainPrepTask {
  id: string;
  title: string;
  nextDueDate: IsoDate;
  templateKey: string | null;
  active: boolean;
}

export interface RainPrep {
  season: RainySeason;
  label: string;
  start: IsoDate;
  end: IsoDate;
  daysToStart: number;
  /** Vencem durante as chuvas: vale antecipar para `suggested`. */
  toAnticipate: (RainPrepTask & { suggested: IsoDate })[];
  /** Já vencem antes das chuvas. */
  ready: RainPrepTask[];
}

/**
 * O que o plano deve mostrar sobre as próximas chuvas, ou null quando não há o que
 * mostrar: estado sem estação, chuvas longe demais ou já em curso, ou nenhuma tarefa de
 * antes das chuvas no plano.
 */
export function rainPrep(state: string | null | undefined, today: IsoDate, tasks: readonly RainPrepTask[]): RainPrep | null {
  const season = rainySeason(state);
  if (!season || inRainySeason(season, today)) return null;
  const start = nextSeasonStart(season, today);
  const daysToStart = diffDays(today, start);
  if (daysToStart > RAIN_PREP_WINDOW_DAYS) return null;
  const end = seasonEnd(season, start);
  const relevant = tasks.filter((t) => t.active && isBeforeRain(t.templateKey));
  if (!relevant.length) return null;
  const target = addDays(start, -RAIN_PREP_LEAD_DAYS);
  const suggested = target > today ? target : addDays(today, 1);
  return {
    season,
    label: seasonLabel(season),
    start,
    end,
    daysToStart,
    toAnticipate: relevant.filter((t) => t.nextDueDate >= start && t.nextDueDate <= end).map((t) => ({ ...t, suggested })),
    ready: relevant.filter((t) => t.nextDueDate < start),
  };
}
