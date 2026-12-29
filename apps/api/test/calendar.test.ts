import { describe, expect, it } from 'vitest';
import { addDays, defaultFeatures, todayIn } from '@zelo/shared';
import { buildIcs, foldIcsLine } from '../src/lib/ics';
import { setupTestApp, validUser } from './helpers';

const t = setupTestApp();
const today = todayIn('America/Sao_Paulo');

describe('arquivo iCalendar', () => {
  it('escapa texto, dobra linhas longas sem cortar acento e usa dia inteiro', () => {
    const ics = buildIcs({
      name: 'Zelo',
      now: new Date('2026-12-29T12:00:00Z'),
      events: [{ uid: 'a@zelo', date: '2026-12-31', summary: 'Limpar calhas, rufos; condutores' }],
    });
    expect(ics).toContain('DTSTART;VALUE=DATE:20261231\r\nDTEND;VALUE=DATE:20270101');
    expect(ics).toContain('SUMMARY:Limpar calhas\\, rufos\\; condutores');
    expect(ics).toContain('DTSTAMP:20261229T120000Z');
    const folded = foldIcsLine(`DESCRIPTION:${'manutenção '.repeat(20)}`);
    for (const line of folded.split('\r\n')) expect(Buffer.byteLength(line)).toBeLessThanOrEqual(75);
    expect(folded.split('\r\n ').join('')).toBe(`DESCRIPTION:${'manutenção '.repeat(20)}`);
  });
});

describe('agenda assinável', () => {
  it('o link mostra as manutenções e visitas; gerar outro invalida o anterior; desligar apaga', async () => {
    const ana = await t.client();
    expect((await ana.post('/api/auth/register', { ...validUser, name: 'Ana', email: 'ana@exemplo.com' })).statusCode).toBe(201);
    const propertyId = (
      await ana.post('/api/properties', { name: 'Casa da Serra', kind: 'house', features: defaultFeatures('house') })
    ).json().property.id as string;
    const issue = (
      await ana.post(`/api/properties/${propertyId}/issues`, { title: 'Goteira na sala', category: 'structure' })
    ).json().issue;
    expect((await ana.patch(`/api/issues/${issue.id}`, { scheduledOn: addDays(today, 5) })).statusCode).toBe(200);

    expect((await ana.get('/api/account/calendar')).json().calendar).toEqual({ enabled: false, createdAt: null });
    const created = (await ana.post('/api/account/calendar')).json().calendar;
    expect(created.enabled).toBe(true);
    expect(created.url).toMatch(/\/api\/public\/calendar\/[\w-]{43}\.ics$/);
    // A URL só aparece ao criar.
    expect((await ana.get('/api/account/calendar')).json().calendar.url).toBeUndefined();

    const path = new URL(created.url).pathname;
    const anon = await t.client();
    const res = await anon.get(path);
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toContain('text/calendar');
    const body = res.body.replace(/\r\n /g, '');
    expect(body).toContain('BEGIN:VCALENDAR');
    expect(body).toContain('Limpar calhas\\, rufos e condutores · Casa da Serra');
    expect(body).toContain(`SUMMARY:Visita: Goteira na sala · Casa da Serra`);
    expect(body).toContain(`DTSTART;VALUE=DATE:${addDays(today, 5).replaceAll('-', '')}`);
    expect(body).not.toContain('R$');

    // Outro link: o anterior para de funcionar.
    const second = (await ana.post('/api/account/calendar')).json().calendar;
    expect((await anon.get(path)).statusCode).toBe(404);
    const secondPath = new URL(second.url).pathname;
    expect((await anon.get(secondPath)).statusCode).toBe(200);

    // Desligar.
    expect((await ana.delete('/api/account/calendar')).statusCode).toBe(204);
    expect((await anon.get(secondPath)).statusCode).toBe(404);
    expect((await ana.get('/api/account/calendar')).json().calendar.enabled).toBe(false);
  });
});
