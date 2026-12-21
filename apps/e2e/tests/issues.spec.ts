import { expect, test } from '@playwright/test';
import { addDays, todayIn } from '@zelo/shared';
import { createProperty, register, uniqueEmail } from './helpers';

test('solicitação: anota, compara orçamentos, aprova, acompanha e registra no histórico', async ({ page }) => {
  await register(page, 'Rita', uniqueEmail('solicitacao'));
  const propertyId = await createProperty(page);

  // O nome antigo da aba continua levando ao lugar certo.
  await page.goto(`/app/imoveis/${propertyId}?aba=pendencias`);
  await expect(page.getByRole('link', { name: 'Solicitações' }).last()).toHaveAttribute('aria-current', 'page');
  await expect(page.getByText('Algo quebrou ou precisa de conserto?')).toBeVisible();

  // Anota: a página da solicitação abre em seguida.
  await page.getByRole('button', { name: 'Nova solicitação' }).click();
  const dialog = page.getByRole('dialog', { name: 'Nova solicitação' });
  await dialog.getByLabel('O que precisa de conserto').fill('Vazamento na pia da cozinha');
  await dialog.getByLabel('Categoria').selectOption('hydraulic');
  await dialog.getByLabel('Prioridade').selectOption('high');
  await dialog.getByLabel('Data marcada (opcional)').fill(addDays(todayIn(), 5));
  await dialog.getByRole('button', { name: 'Criar solicitação' }).click();
  await expect(page.getByRole('heading', { name: 'Vazamento na pia da cozinha' })).toBeVisible();
  await expect(page.getByText('Próximo passo')).toBeVisible();

  // Dois orçamentos, comparados do menor para o maior.
  for (const [value, days] of [
    ['300,00', '3'],
    ['250,00', '2'],
  ]) {
    await page.getByRole('button', { name: /Adicionar( outro)? orçamento|Anotar orçamento/ }).first().click();
    const quote = page.getByRole('dialog', { name: 'Adicionar orçamento' });
    await quote.getByLabel('Valor (R$)').fill(value!);
    await quote.getByLabel('Prazo (dias)').fill(days!);
    await quote.getByRole('button', { name: 'Anotar orçamento' }).click();
    await expect(quote).toBeHidden();
  }
  await expect(page.getByText('Aguardando aprovação').first()).toBeVisible();
  const quotes = page.getByRole('list', { name: 'Orçamentos' });
  await expect(quotes.getByRole('listitem').first()).toContainText('R$ 250,00');
  await expect(quotes.getByRole('listitem').first()).toContainText('Menor valor');

  await quotes.getByRole('listitem').first().getByRole('button', { name: 'Aprovar' }).click();
  await expect(page.getByText('Orçamento aprovado.', { exact: true })).toBeVisible();
  await expect(quotes.getByText('Rejeitado')).toBeVisible();

  // No painel e na agenda, levando direto à solicitação.
  await page.getByRole('link', { name: 'Início' }).first().click();
  await page.getByRole('link', { name: /Vazamento na pia da cozinha/ }).click();
  await expect(page.getByRole('heading', { name: 'Vazamento na pia da cozinha' })).toBeVisible();
  await page.getByRole('link', { name: 'Agenda' }).first().click();
  await expect(page.getByRole('link', { name: /Vazamento na pia da cozinha.*Solicitação com data marcada/ })).toBeVisible();

  // Na área Solicitações, com o resumo do orçamento aprovado.
  await page.getByRole('link', { name: 'Solicitações' }).first().click();
  await expect(page.getByRole('list', { name: 'Solicitações' }).getByText('Aprovado R$ 250,00')).toBeVisible();
  await page.getByRole('link', { name: /Vazamento na pia da cozinha/ }).click();

  // Acompanha: começou, observação, concluir e registrar.
  await page.getByRole('button', { name: 'O serviço começou' }).click();
  await expect(page.getByText('Serviço em execução.', { exact: true })).toBeVisible();
  await page.getByLabel('Adicionar observação').fill('Encanador trocou o sifão.');
  await page.getByRole('button', { name: 'Anotar' }).click();
  await expect(page.getByRole('list', { name: 'Linha do tempo' }).getByText('Encanador trocou o sifão.')).toBeVisible();

  await page.getByRole('button', { name: 'Concluir', exact: true }).first().click();
  await page.getByRole('button', { name: 'Concluir e registrar no histórico' }).click();
  const resolve = page.getByRole('dialog', { name: 'Registrar no histórico' });
  await expect(resolve.getByLabel('Valor pago (R$)')).toHaveValue('250,00');
  await resolve.getByLabel('Valor pago (R$)').fill('230,00');
  await resolve.getByRole('button', { name: 'Registrar no histórico' }).click();
  await expect(page.getByText('Pronto: o serviço está no histórico do imóvel.')).toBeVisible();
  await expect(page.getByText(/Concluída e registrada no histórico/)).toBeVisible();

  await page.goto(`/app/imoveis/${propertyId}?aba=historico`);
  await expect(page.getByText('Vazamento na pia da cozinha')).toBeVisible();
  await expect(page.getByText('R$ 230,00').first()).toBeVisible();
});

test('solicitação simples: conclui sem registrar e registra depois; cancelada pode ser reaberta', async ({ page }) => {
  await register(page, 'Rita', uniqueEmail('simples'));
  await createProperty(page);
  await page.goto('/app/solicitacoes');
  await page.getByRole('button', { name: 'Nova solicitação' }).first().click();
  const dialog = page.getByRole('dialog', { name: 'Nova solicitação' });
  await dialog.getByLabel('O que precisa de conserto').fill('Trocar lâmpada da garagem');
  await dialog.getByRole('button', { name: 'Criar solicitação' }).click();

  await page.getByRole('button', { name: 'Concluir', exact: true }).first().click();
  await page.getByRole('button', { name: 'Só concluir, sem registrar agora' }).click();
  await expect(page.getByText(/ainda não está no histórico do imóvel/)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Registrar no histórico' })).toBeVisible();

  await page.getByRole('link', { name: 'Solicitações' }).first().click();
  await page.getByRole('button', { name: /Concluídas/ }).click();
  await expect(page.getByText(/não registrada no histórico/)).toBeVisible();

  await page.getByRole('button', { name: 'Nova solicitação' }).first().click();
  await dialog.getByLabel('O que precisa de conserto').fill('Pintar o portão');
  await dialog.getByRole('button', { name: 'Criar solicitação' }).click();
  await page.getByRole('button', { name: 'Cancelar solicitação' }).click();
  const cancel = page.getByRole('dialog', { name: 'Cancelar solicitação' });
  await cancel.getByLabel('Motivo (opcional)').fill('Fica para o ano que vem');
  await cancel.getByRole('button', { name: 'Cancelar solicitação' }).click();
  await expect(page.getByText('Motivo: Fica para o ano que vem')).toBeVisible();
  await page.getByRole('button', { name: 'Reabrir' }).click();
  await expect(page.getByText('Próximo passo')).toBeVisible();
});
