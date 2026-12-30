import type { MailMessage } from './mailer';

function escapeHtml(value: string) {
  return value.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

/** Layout simples, com estilos inline, compatível com a maioria dos clientes de e-mail. */
function layout(opts: { title: string; intro: string; cta: string; url: string; outro: string }) {
  const { title, intro, cta, url, outro } = opts;
  return `<!doctype html>
<html lang="pt-BR"><body style="margin:0;background:#f5f5f4;font-family:Arial,Helvetica,sans-serif;color:#1c1917">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="padding:32px 16px">
<tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;background:#ffffff;border-radius:12px;padding:32px">
<tr><td style="font-size:20px;font-weight:bold;color:#1a5c4c;padding-bottom:24px">Zelo</td></tr>
<tr><td style="font-size:18px;font-weight:bold;padding-bottom:12px">${escapeHtml(title)}</td></tr>
<tr><td style="font-size:15px;line-height:1.6;padding-bottom:24px">${escapeHtml(intro)}</td></tr>
<tr><td style="padding-bottom:24px"><a href="${escapeHtml(url)}" style="display:inline-block;background:#1a5c4c;color:#ffffff;text-decoration:none;font-weight:bold;padding:12px 20px;border-radius:8px">${escapeHtml(cta)}</a></td></tr>
<tr><td style="font-size:13px;line-height:1.6;color:#57534e">${escapeHtml(outro)}<br><br>Se o botão não funcionar, copie este endereço no navegador:<br><span style="word-break:break-all">${escapeHtml(url)}</span></td></tr>
</table></td></tr></table></body></html>`;
}

export function verifyEmailMessage(to: string, name: string, url: string): MailMessage {
  const intro = `Olá, ${name}! Confirme seu e-mail para garantir que os lembretes de manutenção e os avisos de garantia cheguem até você.`;
  const outro = 'O link vale por 48 horas. Se você não criou uma conta no Zelo, ignore esta mensagem.';
  return {
    to,
    subject: 'Confirme seu e-mail no Zelo',
    text: `${intro}\n\nConfirme aqui: ${url}\n\n${outro}`,
    html: layout({ title: 'Confirme seu e-mail', intro, cta: 'Confirmar e-mail', url, outro }),
  };
}

export function resetPasswordMessage(to: string, name: string, url: string): MailMessage {
  const intro = `Olá, ${name}! Recebemos um pedido para redefinir a senha da sua conta no Zelo.`;
  const outro =
    'O link vale por 1 hora e só pode ser usado uma vez. Se não foi você, ignore esta mensagem: sua senha continua a mesma.';
  return {
    to,
    subject: 'Redefinição de senha do Zelo',
    text: `${intro}\n\nCrie uma nova senha aqui: ${url}\n\n${outro}`,
    html: layout({ title: 'Redefina sua senha', intro, cta: 'Criar nova senha', url, outro }),
  };
}

export function passwordChangedMessage(to: string, name: string, url: string): MailMessage {
  const intro = `Olá, ${name}! A senha da sua conta no Zelo acabou de ser alterada e as outras sessões foram encerradas.`;
  const outro = 'Se não foi você, redefina sua senha imediatamente pelo link acima.';
  return {
    to,
    subject: 'Sua senha do Zelo foi alterada',
    text: `${intro}\n\nNão foi você? Redefina a senha: ${url}\n\n${outro}`,
    html: layout({ title: 'Senha alterada', intro, cta: 'Não fui eu', url, outro }),
  };
}

export interface DigestItem {
  title: string;
  propertyName: string;
  dueDate: string;
  kind:
    | 'overdue'
    | 'due_soon'
    | 'warranty_expiring'
    | 'document_expiring'
    | 'document_expired'
    | 'bill_due_soon'
    | 'bill_overdue'
    | 'policy_expiring'
    | 'rent_overdue'
    | 'resident_request'
    | 'building_document_shared'
    | 'building_meeting_shared'
    | 'building_request_update';
  /** Complemento da linha (a unidade de quem abriu, o edifício que liberou). */
  detail?: string;
}

function formatBrDate(iso: string) {
  const [y, m, d] = iso.split('-');
  return `${d}/${m}/${y}`;
}

const VERB: Record<DigestItem['kind'], string> = {
  overdue: 'venceu em',
  due_soon: 'vence em',
  warranty_expiring: 'garantia acaba em',
  document_expiring: 'vence em',
  document_expired: 'venceu em',
  bill_due_soon: 'vence em',
  bill_overdue: 'venceu em',
  policy_expiring: 'vigência termina em',
  rent_overdue: 'venceu em',
  resident_request: 'aberta em',
  building_document_shared: 'liberado em',
  building_meeting_shared: 'compartilhada em',
  building_request_update: 'atualizada em',
};

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** Resumo diário: um único e-mail com tudo o que pede atenção (manutenções, documentos e garantias). */
export function remindersDigestMessage(to: string, name: string, items: DigestItem[], url: string): MailMessage {
  const overdue = items.filter((i) => i.kind === 'overdue');
  const soon = items.filter((i) => i.kind === 'due_soon');
  const warranties = items.filter((i) => i.kind === 'warranty_expiring');
  const expired = items.filter((i) => i.kind === 'document_expired');
  const expiring = items.filter((i) => i.kind === 'document_expiring' || i.kind === 'policy_expiring');
  const bills = items.filter((i) => i.kind === 'bill_due_soon' || i.kind === 'bill_overdue');
  const rents = items.filter((i) => i.kind === 'rent_overdue');
  const requests = items.filter((i) => i.kind === 'resident_request');
  const shared = items.filter((i) => i.kind === 'building_document_shared' || i.kind === 'building_meeting_shared');
  const mine = items.filter((i) => i.kind === 'building_request_update');
  const subject =
    overdue.length > 0
      ? `${plural(overdue.length, 'manutenção atrasada', 'manutenções atrasadas')} no seu imóvel`
      : expired.length > 0
        ? `${plural(expired.length, 'documento do imóvel venceu', 'documentos do imóvel venceram')}`
        : soon.length > 0
          ? `${plural(soon.length, 'manutenção vence', 'manutenções vencem')} esta semana`
          : expiring.length > 0
            ? `${plural(expiring.length, 'documento do imóvel vence', 'documentos do imóvel vencem')} em breve`
            : bills.length > 0
              ? `${plural(bills.length, 'conta do imóvel vence', 'contas do imóvel vencem')} em breve`
              : rents.length > 0
                ? `${plural(rents.length, 'aluguel a confirmar', 'aluguéis a confirmar')}`
                : requests.length > 0
                  ? `${plural(requests.length, 'solicitação nova de morador', 'solicitações novas de moradores')}`
                  : mine.length > 0
                    ? `${plural(mine.length, 'solicitação sua ao edifício foi atualizada', 'solicitações suas ao edifício foram atualizadas')}`
                    : warranties.length > 0
                    ? `${plural(warranties.length, 'garantia está acabando', 'garantias estão acabando')}`
                    : `Novidades do edifício: ${plural(shared.length, 'item liberado', 'itens liberados')} aos moradores`;

  const line = (i: DigestItem) =>
    [i.title, i.detail, i.propertyName, `${VERB[i.kind]} ${formatBrDate(i.dueDate)}`].filter(Boolean).join(' · ');
  const textBlocks = [
    overdue.length ? `Atrasadas:\n${overdue.map((i) => `- ${line(i)}`).join('\n')}` : '',
    expired.length ? `Documentos vencidos (providencie a renovação):\n${expired.map((i) => `- ${line(i)}`).join('\n')}` : '',
    soon.length ? `Vencem nos próximos dias:\n${soon.map((i) => `- ${line(i)}`).join('\n')}` : '',
    expiring.length
      ? `Documentos vencendo (renovar pode levar semanas):\n${expiring.map((i) => `- ${line(i)}`).join('\n')}`
      : '',
    bills.length ? `Contas a pagar:\n${bills.map((i) => `- ${line(i)}`).join('\n')}` : '',
    rents.length ? `Aluguéis não marcados como recebidos:\n${rents.map((i) => `- ${line(i)}`).join('\n')}` : '',
    warranties.length
      ? `Garantias acabando (acione antes do fim, se houver defeito):\n${warranties.map((i) => `- ${line(i)}`).join('\n')}`
      : '',
    requests.length ? `Solicitações de moradores:\n${requests.map((i) => `- ${line(i)}`).join('\n')}` : '',
    mine.length ? `Suas solicitações ao edifício:\n${mine.map((i) => `- ${line(i)}`).join('\n')}` : '',
    shared.length ? `Liberados pelo edifício aos moradores:\n${shared.map((i) => `- ${line(i)}`).join('\n')}` : '',
  ].filter(Boolean);

  const rows = (list: DigestItem[], color: string) =>
    list
      .map(
        (i) => `<tr><td style="padding:10px 0;border-bottom:1px solid #e7e5e4">
<div style="font-size:15px;font-weight:bold;color:#1c1917">${escapeHtml(i.title)}</div>
<div style="font-size:13px;color:#57534e">${i.detail ? `${escapeHtml(i.detail)} · ` : ''}${escapeHtml(i.propertyName)} · <span style="color:${color}">${VERB[i.kind]} ${formatBrDate(i.dueDate)}</span></div>
</td></tr>`,
      )
      .join('');
  const section = (title: string, list: DigestItem[], color: string) =>
    list.length
      ? `<tr><td style="font-size:13px;font-weight:bold;text-transform:uppercase;letter-spacing:.04em;color:${color};padding-top:16px">${title}</td></tr>${rows(list, color)}`
      : '';

  const html = `<!doctype html>
<html lang="pt-BR"><body style="margin:0;background:#f5f5f4;font-family:Arial,Helvetica,sans-serif;color:#1c1917">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="padding:32px 16px"><tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;background:#ffffff;border-radius:12px;padding:32px">
<tr><td style="font-size:20px;font-weight:bold;color:#1a5c4c;padding-bottom:24px">Zelo</td></tr>
<tr><td style="font-size:15px;line-height:1.6">Olá, ${escapeHtml(name)}! Estes itens do seu imóvel pedem atenção:</td></tr>
${section('Atrasadas', overdue, '#b91c1c')}
${section('Documentos vencidos', expired, '#b91c1c')}
${section('Vencem nos próximos dias', soon, '#b45309')}
${section('Documentos vencendo', expiring, '#b45309')}
${section('Contas a pagar', bills, '#b45309')}
${section('Aluguéis a confirmar', rents, '#b45309')}
${section('Garantias acabando', warranties, '#1a5c4c')}
${section('Solicitações de moradores', requests, '#1a5c4c')}
${section('Suas solicitações ao edifício', mine, '#1a5c4c')}
${section('Liberados pelo edifício', shared, '#1a5c4c')}
<tr><td style="padding-top:24px"><a href="${escapeHtml(url)}" style="display:inline-block;background:#1a5c4c;color:#ffffff;text-decoration:none;font-weight:bold;padding:12px 20px;border-radius:8px">Ver no Zelo</a></td></tr>
<tr><td style="font-size:12px;line-height:1.6;color:#78716c;padding-top:24px">Você recebe este resumo porque os lembretes por e-mail estão ativados. Para desativar, acesse Configurações no Zelo.</td></tr>
</table></td></tr></table></body></html>`;

  return {
    to,
    subject,
    text: `Olá, ${name}! Estes itens do seu imóvel pedem atenção:\n\n${textBlocks.join('\n\n')}\n\nVer no Zelo: ${url}\n\nPara desativar estes e-mails, acesse Configurações no Zelo.`,
    html,
  };
}

const ROLE_TEXT = {
  editor: 'registrar serviços e acompanhar o plano',
  viewer: 'acompanhar o plano e o histórico',
  professional: 'cuidar, como profissional, do plano, dos serviços e das vistorias',
} as const;

export function propertyInviteMessage(
  to: string,
  inviterName: string,
  propertyName: string,
  role: 'editor' | 'viewer' | 'professional',
  url: string,
): MailMessage {
  const intro = `${inviterName} convidou você para ${ROLE_TEXT[role]} do imóvel "${propertyName}" no Zelo, o histórico digital de manutenção da casa.`;
  const outro = `O convite vale por 7 dias e só pode ser aceito com uma conta no Zelo usando este e-mail (${to}). Se você não esperava este convite, ignore esta mensagem.`;
  return {
    to,
    subject: `${inviterName} compartilhou "${propertyName}" com você no Zelo`,
    text: `${intro}\n\nAceite aqui: ${url}\n\n${outro}`,
    html: layout({ title: 'Você recebeu um convite', intro, cta: 'Ver convite', url, outro }),
  };
}

export function tenantInviteMessage(to: string, inviterName: string, propertyName: string, url: string): MailMessage {
  const intro = `${inviterName} convidou você, como inquilino, para acompanhar o imóvel "${propertyName}" no Zelo: o manual do imóvel, as manutenções que ficam com você, o contrato, as vistorias e as solicitações que você abrir.`;
  const outro = `Você não vê as finanças nem os documentos do proprietário. O convite vale por 7 dias e só pode ser aceito com uma conta no Zelo usando este e-mail (${to}). Se você não esperava este convite, ignore esta mensagem.`;
  return {
    to,
    subject: `${inviterName} convidou você para o imóvel "${propertyName}" no Zelo`,
    text: `${intro}\n\nAceite aqui: ${url}\n\n${outro}`,
    html: layout({ title: 'Você recebeu um convite de inquilino', intro, cta: 'Ver convite', url, outro }),
  };
}

/** O proprietário deu acesso usando o código de conexão do profissional. */
export function professionalConnectedMessage(to: string, ownerName: string, propertyName: string, url: string): MailMessage {
  const intro = `${ownerName} deu a você acesso, como profissional, ao imóvel "${propertyName}" no Zelo, usando o seu código de conexão. O imóvel já aparece no seu painel de clientes.`;
  const outro = 'Se você não passou o seu código para essa pessoa, gere um novo código no seu perfil profissional e remova o acesso pelo painel.';
  return {
    to,
    subject: `${ownerName} deu acesso ao imóvel "${propertyName}" no Zelo`,
    text: `${intro}\n\nAbra o painel: ${url}\n\n${outro}`,
    html: layout({ title: 'Você tem um novo imóvel de cliente', intro, cta: 'Abrir o painel', url, outro }),
  };
}

export function propertyTransferMessage(to: string, sellerName: string, propertyName: string, url: string): MailMessage {
  const intro = `${sellerName} quer transferir para você o imóvel "${propertyName}" no Zelo, com todo o histórico de manutenção, fotos, notas e garantias. Ao aceitar, você passa a ser o proprietário do registro.`;
  const outro = `A transferência vale por 7 dias e só pode ser aceita com uma conta no Zelo usando este e-mail (${to}). Se você não reconhece este pedido, ignore esta mensagem.`;
  return {
    to,
    subject: `Transferência do imóvel "${propertyName}" no Zelo`,
    text: `${intro}\n\nVeja os detalhes e aceite: ${url}\n\n${outro}`,
    html: layout({ title: 'Um imóvel está sendo transferido para você', intro, cta: 'Ver transferência', url, outro }),
  };
}

export function transferCompletedMessage(
  to: string,
  name: string,
  buyerName: string,
  propertyName: string,
  keptAccess: boolean,
  url: string,
): MailMessage {
  const intro = `Olá, ${name}! ${buyerName} aceitou a transferência do imóvel "${propertyName}". O histórico agora pertence a essa conta.`;
  const outro = keptAccess
    ? 'Você continua com acesso de leitura ao histórico, enquanto o novo proprietário permitir.'
    : 'Você não tem mais acesso a este imóvel no Zelo.';
  return {
    to,
    subject: `Transferência de "${propertyName}" concluída`,
    text: `${intro}\n\n${outro}\n\n${url}`,
    html: layout({ title: 'Transferência concluída', intro, cta: 'Abrir o Zelo', url, outro }),
  };
}

export function inviteDeclinedMessage(
  to: string,
  name: string,
  invitedEmail: string,
  propertyName: string,
  kind: 'member' | 'transfer',
  url: string,
): MailMessage {
  const what = kind === 'transfer' ? 'a transferência do imóvel' : 'o convite para o imóvel';
  const intro = `Olá, ${name}! ${invitedEmail} recusou ${what} "${propertyName}" no Zelo.`;
  const outro =
    kind === 'transfer'
      ? 'Nada mudou: você continua como proprietário, com o histórico completo. Se foi engano, envie um novo pedido de transferência.'
      : 'Se foi engano, você pode enviar um novo convite.';
  return {
    to,
    subject: kind === 'transfer' ? `Transferência de "${propertyName}" recusada` : `Convite para "${propertyName}" recusado`,
    text: `${intro}\n\n${outro}\n\n${url}`,
    html: layout({ title: kind === 'transfer' ? 'Transferência recusada' : 'Convite recusado', intro, cta: 'Abrir o Zelo', url, outro }),
  };
}

/**
 * Para quem perdeu o acesso porque o imóvel mudou de dono. Não diz quem comprou: só que o imóvel
 * mudou de proprietário.
 */
export function accessEndedMessage(to: string, name: string, propertyName: string, formerOwner: boolean, url: string): MailMessage {
  const intro = `Olá, ${name}! O imóvel "${propertyName}" mudou de proprietário no Zelo, e você não tem mais acesso a ele.`;
  const outro = formerOwner
    ? 'Os dossiês que você emitiu e os PDFs que já baixou continuam conferíveis pelo código, na página de verificação do Zelo.'
    : 'Se ainda precisar acompanhar o imóvel, peça um novo convite ao proprietário atual.';
  return {
    to,
    subject: `Seu acesso a "${propertyName}" terminou`,
    text: `${intro}\n\n${outro}\n\n${url}`,
    html: layout({ title: 'Acesso encerrado', intro, cta: 'Abrir o Zelo', url, outro }),
  };
}

const ORG_ROLE_TEXT = { admin: 'administrar', manager: 'trabalhar como gerente predial', assistant: 'trabalhar como assistente' } as const;

/** Convite para a equipe de uma administradora. */
export function organizationInviteMessage(
  to: string,
  inviterName: string,
  organizationName: string,
  role: keyof typeof ORG_ROLE_TEXT,
  url: string,
): MailMessage {
  const intro = `${inviterName} convidou você para ${ORG_ROLE_TEXT[role]} na equipe da administradora "${organizationName}" no Zelo.`;
  const outro = `Você só verá os edifícios que os síndicos liberarem para a administradora, nunca as unidades dos moradores. O convite vale por 7 dias e só pode ser aceito com uma conta no Zelo usando este e-mail (${to}). Se você não esperava este convite, ignore esta mensagem.`;
  return {
    to,
    subject: `Convite para a equipe de "${organizationName}" no Zelo`,
    text: `${intro}\n\nAceite aqui: ${url}\n\n${outro}`,
    html: layout({ title: 'Você recebeu um convite', intro, cta: 'Ver convite', url, outro }),
  };
}

/** O síndico deu (ou encerrou) acesso do edifício à administradora. */
export function managementChangedMessage(
  to: string,
  managerName: string,
  buildingName: string,
  organizationName: string,
  started: boolean,
  url: string,
): MailMessage {
  const intro = started
    ? `${managerName} deu à administradora "${organizationName}" acesso ao edifício "${buildingName}" no Zelo. O edifício já aparece na carteira.`
    : `${managerName} encerrou o acesso da administradora "${organizationName}" ao edifício "${buildingName}" no Zelo. A equipe não vê mais o edifício.`;
  const outro = started
    ? 'O acesso é só ao edifício e às áreas comuns: as unidades e os dados dos moradores continuam privados.'
    : 'O histórico do edifício continua com o condomínio. Os relatórios que você já baixou continuam com você.';
  return {
    to,
    subject: started ? `"${buildingName}" entrou na carteira de "${organizationName}"` : `"${buildingName}" saiu da carteira de "${organizationName}"`,
    text: `${intro}\n\nAbrir a carteira: ${url}\n\n${outro}`,
    html: layout({ title: started ? 'Novo edifício na carteira' : 'Edifício saiu da carteira', intro, cta: 'Abrir a carteira', url, outro }),
  };
}

/** A administradora pré-cadastrou o edifício e convida o síndico a conferir e assumir. */
export function buildingDraftInviteMessage(
  to: string,
  managerName: string,
  inviterName: string,
  organizationName: string,
  buildingName: string,
  message: string | null,
  url: string,
): MailMessage {
  const intro = `Olá, ${managerName}. ${inviterName}, da administradora "${organizationName}", pré-cadastrou o edifício "${buildingName}" no Zelo e convida você, como síndico, a conferir os dados e assumir a gestão.${message ? ` Mensagem da administradora: "${message}"` : ''}`;
  const outro = `Nada fica ativo sem você: o edifício só passa a existir no Zelo se você aceitar, com você como responsável, e você escolhe o que a administradora pode fazer. Se não é o síndico ou não reconhece o pedido, recuse pelo link. O convite vale por 14 dias e só pode ser aceito com uma conta no Zelo usando este e-mail (${to}).`;
  return {
    to,
    subject: `Confirme o edifício "${buildingName}" no Zelo`,
    text: `${intro}\n\nConferir e responder: ${url}\n\n${outro}`,
    html: layout({ title: 'Confirme o edifício do seu condomínio', intro, cta: 'Conferir os dados', url, outro }),
  };
}

/** O síndico respondeu ao pré-cadastro. */
export function buildingDraftAnsweredMessage(to: string, buildingName: string, accepted: boolean, detail: string, url: string): MailMessage {
  const intro = accepted
    ? `O síndico aceitou o pré-cadastro de "${buildingName}" no Zelo: o edifício entrou na carteira (${detail}).`
    : `O síndico recusou o pré-cadastro de "${buildingName}" no Zelo. Motivo indicado: ${detail}. O pré-cadastro foi encerrado e os dados de contato do síndico foram apagados.`;
  return {
    to,
    subject: accepted ? `"${buildingName}" foi confirmado pelo síndico` : `O síndico recusou o pré-cadastro de "${buildingName}"`,
    text: `${intro}\n\nAbrir a carteira: ${url}`,
    html: layout({ title: accepted ? 'Edifício confirmado' : 'Pré-cadastro recusado', intro, cta: 'Abrir a carteira', url, outro: 'Você recebe este aviso por administrar a administradora no Zelo.' }),
  };
}
