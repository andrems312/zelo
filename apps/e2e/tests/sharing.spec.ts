import { expect, test } from '@playwright/test';
import { createProperty, lastEmailTo, linkFrom, PASSWORD, register, uniqueEmail } from './helpers';

test('convite: a pessoa cria a conta pelo link e entra só com acesso de leitura', async ({ page, browser }) => {
  await register(page, 'Dona Ana', uniqueEmail('dona'));
  const propertyId = await createProperty(page, 'Apartamento Centro');
  await page.goto(`/app/imoveis/${propertyId}`);

  const friendEmail = uniqueEmail('amiga');
  await page.getByRole('button', { name: 'Compartilhar' }).click();
  await page.getByLabel('E-mail da pessoa').fill(friendEmail);
  await page.getByText('Só visualiza', { exact: true }).click();
  await page.getByRole('button', { name: 'Enviar convite' }).click();
  await expect(page.getByText('Aguardando aceite')).toBeVisible();

  const friend = await (await browser.newContext()).newPage();
  await friend.goto(linkFrom((await lastEmailTo(friendEmail, /compartilhou/)).text));
  await expect(friend.getByRole('heading', { name: 'Você recebeu um convite' })).toBeVisible();
  await friend.getByRole('link', { name: 'Criar conta grátis' }).click();
  await expect(friend.getByLabel('E-mail')).toHaveValue(friendEmail);
  await friend.getByLabel('Seu nome').fill('Bia');
  await friend.getByLabel('Senha', { exact: true }).fill(PASSWORD);
  await friend.getByRole('checkbox', { name: /Li e aceito/ }).check();
  await friend.getByRole('button', { name: 'Criar conta' }).click();
  await friend.getByRole('button', { name: 'Aceitar convite' }).click();

  await expect(friend).toHaveURL(new RegExp(`/app/imoveis/${propertyId}`));
  await expect(friend.getByText(/Compartilhado com você · acesso só de leitura/)).toBeVisible();
  // Leitor não vê ações de edição.
  await expect(friend.getByRole('button', { name: /como feita/ })).toHaveCount(0);
  await expect(friend.getByRole('button', { name: 'Nova tarefa' })).toHaveCount(0);

  // O dono vê a pessoa na lista.
  await page.reload();
  await page.getByRole('button', { name: '2 pessoas' }).click();
  await expect(page.getByRole('dialog')).toContainText(friendEmail);
});

test('transferência: o comprador vira proprietário e o vendedor fica só com o histórico', async ({ page, browser }) => {
  await register(page, 'Vendedor', uniqueEmail('vendedor'));
  const propertyId = await createProperty(page, 'Casa à venda');
  await page.goto(`/app/imoveis/${propertyId}?aba=sobre`);

  const buyerEmail = uniqueEmail('comprador');
  await page.getByRole('link', { name: 'Preparar transferência' }).click();
  await expect(page).toHaveURL(new RegExp(`/app/imoveis/${propertyId}/transferencia`));
  await expect(page.getByRole('list', { name: 'Etapas da transferência' })).toBeVisible();
  await page.getByRole('button', { name: 'Continuar para a entrega' }).click();
  await page.getByLabel('E-mail do novo proprietário').fill(buyerEmail);
  await page.getByLabel(/Continuar vendo o histórico/).check();
  await page.getByRole('button', { name: 'Revisar a entrega' }).click();
  await expect(page.getByText('Isto não substitui a escritura')).toBeVisible();
  const send = page.getByRole('button', { name: 'Enviar pedido de transferência' });
  await expect(send).toBeDisabled();
  await page.getByLabel(/Revisei o que será entregue/).check();
  await send.click();
  await expect(page.getByText('Aguardando o aceite')).toBeVisible();
  await page.goto(`/app/imoveis/${propertyId}?aba=sobre`);
  await expect(page.getByText('Transferência aguardando aceite')).toBeVisible();
  await expect(page.getByText('O imóvel está com o mesmo proprietário desde o cadastro no Zelo.')).toBeVisible();

  const buyer = await (await browser.newContext()).newPage();
  await register(buyer, 'Compradora', buyerEmail);
  await buyer.goto(linkFrom((await lastEmailTo(buyerEmail, /^Transferência do imóvel/)).text));
  const accept = buyer.getByRole('button', { name: 'Aceitar a transferência' });
  await expect(accept).toBeDisabled();
  await buyer.getByLabel(/Revisei o que vou receber/).check();
  await accept.click();
  await expect(buyer).toHaveURL(new RegExp(`/app/imoveis/${propertyId}`));
  await expect(buyer.getByRole('button', { name: 'Dossiê PDF' })).toBeVisible();

  // Quem vendeu vê só o histórico até a venda: sem abas, plano, pessoas nem dossiê.
  await page.reload();
  await expect(page.getByText(/Você vendeu este imóvel em/)).toBeVisible();
  await expect(page.getByRole('navigation', { name: 'Seções do imóvel' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: /Compartilhar|pessoas/ })).toHaveCount(0);
  await expect(page.getByRole('link', { name: /Preparar transferência|Acompanhar/ })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Sair do imóvel' })).toBeVisible();

  // O histórico de proprietários registra a passagem, só com as datas.
  const owners = page.getByRole('list', { name: 'Passagens de proprietário' });
  await expect(owners.getByRole('listitem')).toHaveCount(2);
  await expect(owners.getByText('Transferido ao 2º proprietário')).toBeVisible();
  await expect(owners).not.toContainText(buyerEmail);
});
