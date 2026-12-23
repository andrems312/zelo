import { expect, test } from '@playwright/test';
import { api, createProperty, lastEmailTo, linkFrom, register, uniqueEmail } from './helpers';

test('a marca de período do Histórico segue o momento do registro, não a data do serviço', async ({ page, browser }) => {
  await register(page, 'Vera', uniqueEmail('vendedora'));
  const propertyId = await createProperty(page, 'Casa do Morro');
  await api(page.request, 'POST', `/properties/${propertyId}/records`, {
    title: 'Pintura da fachada',
    category: 'other',
    performedOn: '2026-03-10',
  });

  const buyerEmail = uniqueEmail('comprador');
  await api(page.request, 'POST', `/properties/${propertyId}/transfer`, { email: buyerEmail });
  const token = new URLSearchParams(linkFrom((await lastEmailTo(buyerEmail, /Transferência do imóvel/)).text).split('?')[1]).get('token')!;
  const buyer = await (await browser.newContext()).newPage();
  await register(buyer, 'Caio', buyerEmail);
  await api(buyer.request, 'POST', '/invites/accept', { token, confirmTransfer: true });

  // O novo dono lança um serviço feito antes da compra (o recibo estava na gaveta) e um de agora.
  await api(buyer.request, 'POST', `/properties/${propertyId}/records`, {
    title: 'Troca do telhado',
    category: 'other',
    performedOn: '2026-01-05',
  });
  await api(buyer.request, 'POST', `/properties/${propertyId}/records`, {
    title: 'Conserto do portão',
    category: 'other',
    performedOn: new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date()),
  });

  await buyer.goto(`/app/imoveis/${propertyId}`);
  await buyer.getByRole('link', { name: 'Histórico' }).click();
  const row = (title: string) => buyer.getByRole('button', { name: new RegExp(title) });
  await expect(row('Pintura da fachada')).toContainText('1º proprietário');
  await expect(row('Troca do telhado')).toContainText('registrado pelo 2º proprietário');
  await expect(row('Conserto do portão')).not.toContainText('proprietário');
});
