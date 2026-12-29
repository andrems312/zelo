import { addDays, addInterval, intervalToDays, type IsoDate } from './dates';
import type { TaskTemplate } from './catalog';
import { rainAlignedDueDate } from './climate';

export interface PlannedTask {
  template: TaskTemplate;
  nextDueDate: IsoDate;
}

/**
 * Primeira data de cada tarefa num plano novo.
 *
 * Não sabemos quando cada manutenção foi feita pela última vez, então:
 * - Imóvel entregue há pouco tempo: conta a partir da entrega (ex.: entregue em março,
 *   limpeza semestral → setembro), enquanto essa data ainda estiver no futuro.
 * - Nos demais casos, as tarefas são espalhadas pelas próximas semanas, para que o
 *   plano não comece com tudo vencendo no mesmo dia. Quanto mais longo o intervalo,
 *   mais à frente a primeira data. O usuário ajusta com "Já fiz em...".
 * - Com o estado do imóvel, calhas, telhado e vedações caem um pouco antes da próxima
 *   época de chuvas, quando isso couber no primeiro intervalo (ver climate.ts).
 */
export function buildInitialPlan(
  templates: readonly TaskTemplate[],
  today: IsoDate,
  handoverDate?: IsoDate | null,
  state?: string | null,
): PlannedTask[] {
  const ordered = [...templates].sort(
    (a, b) => intervalToDays(a.interval.value, a.interval.unit) - intervalToDays(b.interval.value, b.interval.unit),
  );

  return ordered.map((template, index) => {
    const { value, unit } = template.interval;

    if (handoverDate && handoverDate <= today) {
      const fromHandover = addInterval(handoverDate, value, unit);
      if (fromHandover > today) return { template, nextDueDate: fromHandover };
    }

    const intervalDays = intervalToDays(value, unit);
    const beforeRain = rainAlignedDueDate(template.key, intervalDays, state, today);
    if (beforeRain) return { template, nextDueDate: beforeRain };
    const base = Math.min(Math.max(Math.round(intervalDays * 0.25), 7), 60);
    const stagger = (index % 5) * 3;
    return { template, nextDueDate: addDays(today, Math.min(base + stagger, intervalDays)) };
  });
}

export type TaskStatus = 'overdue' | 'due_soon' | 'scheduled';

/** Janela em que uma tarefa aparece como "vence em breve". */
export const DUE_SOON_DAYS = 14;

export function taskStatus(nextDueDate: IsoDate, today: IsoDate): TaskStatus {
  if (nextDueDate < today) return 'overdue';
  if (nextDueDate <= addDays(today, DUE_SOON_DAYS)) return 'due_soon';
  return 'scheduled';
}
