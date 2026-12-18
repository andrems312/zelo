import { expect, test } from '@playwright/test';
import { createProperty, register, uniqueEmail } from './helpers';

function inDays(n: number) {
  const d = new Date();
  d.setDate(d.getDate() + n);
  return d.toLocaleDateString('sv-SE', { timeZone: 'America/Sao_Paulo' });
}

test('pendência: anota, orça, agenda, aparece no painel e na agenda, e ao resolver vira registro', async ({ page }) => {
  await register(page, 'Rita', uniqueEmail('pendencia'));
  const propertyId = await createProperty(page);

  await page.goto(`/app/imoveis/${propertyId}?aba=pendencias`);
  await expect(page.getByRole('link', { name: 'Pendências' })).toHaveAttribute('aria-current', 'page');
  await expect(page.getByText('Algo quebrou ou precisa de conserto?')).toBeVisible();

  // Anota com orçamento e data: a situação acompanha os dados.
  await page.getByRole('button', { name: 'Nova pendência' }).click();
  const dialog = page.getByRole('dialog', { name: 'Nova pendência' });
  await dialog.getByLabel('O que precisa de conserto').fill('Vazamento na pia da cozinha');
  await dialog.getByLabel('Categoria').selectOption('hydraulic');
  await dialog.getByLabel('Orçamento (R$)').fill('250,00');
  await expect(dialog.getByLabel('Situação')).toHaveValue('quoted');
  await dialog.getByLabel('Data marcada').fill(inDays(5));
  await expect(dialog.getByLabel('Situação')).toHaveValue('scheduled');
  await dialog.getByRole('button', { name: 'Anotar pendência' }).click();
  await expect(dialog).toBeHidden();

  const open = page.getByRole('list', { name: 'Pendências em aberto' });
  await expect(open.getByText('Vazamento na pia da cozinha')).toBeVisible();
  await expect(open.getByText('Agendada')).toBeVisible();
  await expect(open.getByText('Orçamento R$ 250,00')).toBeVisible();

  // No painel "O que fazer agora", com atalho para a aba.
  await page.getByRole('link', { name: 'Início' }).first().click();
  await page.getByRole('link', { name: /Vazamento na pia da cozinha/ }).click();
  await expect(page.getByRole('link', { name: 'Pendências' })).toHaveAttribute('aria-current', 'page');

  // Na agenda, no mês da data marcada.
  await page.getByRole('link', { name: 'Agenda' }).first().click();
  await expect(page.getByRole('link', { name: /Vazamento na pia da cozinha.*Pendência com data marcada/ })).toBeVisible();

  // Resolver: o valor vem do orçamento e o serviço entra no histórico.
  await page.goto(`/app/imoveis/${propertyId}?aba=pendencias`);
  await page.getByRole('button', { name: 'Resolver "Vazamento na pia da cozinha"' }).click();
  const resolve = page.getByRole('dialog', { name: 'Resolver pendência' });
  await expect(resolve.getByLabel('Valor pago (R$)')).toHaveValue('250,00');
  await resolve.getByLabel('Valor pago (R$)').fill('230,00');
  await resolve.getByRole('button', { name: 'Resolver e registrar' }).click();
  await expect(page.getByText('Pendência resolvida e registrada no histórico.')).toBeVisible();
  await expect(page.getByText('Nenhuma pendência em aberto.')).toBeVisible();
  await page.getByRole('button', { name: 'Resolvidas (1)' }).click();
  await expect(page.getByRole('list', { name: 'Pendências resolvidas' }).getByText(/Resolvida em .* · Conserto · ver no histórico/)).toBeVisible();

  await page.getByRole('link', { name: 'Histórico' }).click();
  await expect(page.getByText('Vazamento na pia da cozinha')).toBeVisible();
  await expect(page.getByText('R$ 230,00').first()).toBeVisible();
});
