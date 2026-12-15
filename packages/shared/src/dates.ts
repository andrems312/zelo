/**
 * Datas "de calendário" (sem hora), no formato ISO YYYY-MM-DD.
 * Manutenções vencem num dia, não num instante: trabalhar com strings evita
 * erros de fuso horário (ex.: uma tarefa "pular" de dia à meia-noite UTC).
 */

export type IsoDate = string;
export type IntervalUnit = 'week' | 'month' | 'year';

export const DEFAULT_TIMEZONE = 'America/Sao_Paulo';

const ISO_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

export function isIsoDate(value: string): boolean {
  const m = ISO_RE.exec(value);
  if (!m) return false;
  const d = new Date(Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!));
  return d.getUTCFullYear() === +m[1]! && d.getUTCMonth() === +m[2]! - 1 && d.getUTCDate() === +m[3]!;
}

function parts(date: IsoDate): [number, number, number] {
  const m = ISO_RE.exec(date);
  if (!m) throw new Error(`Data inválida: ${date}`);
  return [+m[1]!, +m[2]!, +m[3]!];
}

function fromUtc(d: Date): IsoDate {
  return d.toISOString().slice(0, 10);
}

/** Hoje, no fuso do usuário. */
export function todayIn(timezone: string = DEFAULT_TIMEZONE, now: Date = new Date()): IsoDate {
  // en-CA formata como YYYY-MM-DD.
  return new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(
    now,
  );
}

export function addDays(date: IsoDate, days: number): IsoDate {
  const [y, m, d] = parts(date);
  return fromUtc(new Date(Date.UTC(y, m - 1, d + days)));
}

/**
 * Soma meses preservando o "fim de mês": 31/jan + 1 mês = 28 (ou 29)/fev, e não 3/mar.
 */
export function addMonths(date: IsoDate, months: number): IsoDate {
  const [y, m, d] = parts(date);
  const target = new Date(Date.UTC(y, m - 1 + months, 1));
  const lastDay = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  target.setUTCDate(Math.min(d, lastDay));
  return fromUtc(target);
}

export function addInterval(date: IsoDate, value: number, unit: IntervalUnit): IsoDate {
  switch (unit) {
    case 'week':
      return addDays(date, value * 7);
    case 'month':
      return addMonths(date, value);
    case 'year':
      return addMonths(date, value * 12);
  }
}

/** Número de dias de `from` até `to` (negativo se `to` for anterior). */
export function diffDays(from: IsoDate, to: IsoDate): number {
  const [y1, m1, d1] = parts(from);
  const [y2, m2, d2] = parts(to);
  return Math.round((Date.UTC(y2, m2 - 1, d2) - Date.UTC(y1, m1 - 1, d1)) / 86_400_000);
}

/** Duração aproximada do intervalo em dias (para ordenar e espaçar tarefas). */
export function intervalToDays(value: number, unit: IntervalUnit): number {
  return unit === 'week' ? value * 7 : unit === 'month' ? value * 30 : value * 365;
}

/** "Toda semana", "A cada 6 meses", "Todo ano", "A cada 3 anos". */
export function formatInterval(value: number, unit: IntervalUnit): string {
  if (value === 1) return unit === 'week' ? 'Toda semana' : unit === 'month' ? 'Todo mês' : 'Todo ano';
  const noun = unit === 'week' ? 'semanas' : unit === 'month' ? 'meses' : 'anos';
  return `A cada ${value} ${noun}`;
}
