import { expect, test } from '@playwright/test';
import { api, createProperty, lastEmailTo, linkFrom, PASSWORD, register, uniqueEmail } from './helpers';

test('a vendedora exclui a conta: o dossiê fora da entrega fica só com a autenticidade; o entregue continua', async ({
  page,
  browser,
}) => {
  await register(page, 'Vera', uniqueEmail('vendedora'));
  const propertyId = await createProperty(page, 'Casa da Ladeira');
  const { record } = await api(page.request, 'POST', `/properties/${propertyId}/records`, {
    title: 'Troca da bomba',
    category: 'other',
    performedOn: '2026-02-10',
  });
  await api(page.request, 'POST', `/records/${record.id}/seal`);
  const { dossier: extra } = await api(page.request, 'POST', `/properties/${propertyId}/dossiers`, { includePhotos: false });
  const { dossier: handed } = await api(page.request, 'POST', `/properties/${propertyId}/dossiers`, { includePhotos: false });
  // A cópia que alguém recebeu antes de a conta sair.
  const pdf = await (await page.request.get(`/api/dossiers/${extra.id}/pdf`)).body();
  expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');

  // Transferência com um dos dossiês anexado.
  const buyerEmail = uniqueEmail('comprador');
  await api(page.request, 'POST', `/properties/${propertyId}/transfer`, { email: buyerEmail, dossierId: handed.id });
  const token = new URLSearchParams(linkFrom((await lastEmailTo(buyerEmail, /Transferência do imóvel/)).text).split('?')[1]).get('token')!;
  const buyer = await (await browser.newContext()).newPage();
  await register(buyer, 'Caio', buyerEmail);
  await api(buyer.request, 'POST', '/invites/accept', { token, confirmTransfer: true });

  // Sem imóvel próprio, a vendedora exclui a conta pelas Configurações.
  await page.goto('/app/configuracoes');
  await page.getByRole('button', { name: 'Excluir conta' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByText(/PDFs dos dossiês que você emitiu em imóveis já vendidos são apagados/)).toBeVisible();
  await dialog.getByLabel('Sua senha').fill(PASSWORD);
  await dialog.getByRole('button', { name: 'Excluir definitivamente' }).click();
  await expect(page).toHaveURL(/\/$/);

  const visitor = await (await browser.newContext()).newPage();
  await visitor.goto(`/verificar/${extra.code}`);
  await expect(visitor.getByRole('heading', { name: 'O conteúdo deste dossiê foi removido do Zelo' })).toBeVisible();
  await expect(visitor.getByText('Casa da Ladeira')).toHaveCount(0);
  await expect(visitor.getByText('Troca da bomba')).toHaveCount(0);
  // A cópia recebida antes continua conferível, no próprio aparelho.
  await visitor.getByLabel('PDF do dossiê para conferir').setInputFiles({ name: 'dossie.pdf', mimeType: 'application/pdf', buffer: pdf });
  await expect(visitor.getByText('O arquivo é idêntico ao PDF emitido')).toBeVisible();

  // O dossiê que foi na entrega continua ativo.
  await visitor.goto(`/verificar/${handed.code}`);
  await expect(visitor.getByRole('heading', { name: 'Histórico autêntico e sem alterações' })).toBeVisible();
  await expect(visitor.getByText('Troca da bomba')).toBeVisible();

  // Um código que não existe explica o prazo de conferência.
  await visitor.goto('/verificar/ABCD2345EFGH');
  await expect(visitor.getByText(/conferidos por 5 anos depois da emissão/)).toBeVisible();
});
