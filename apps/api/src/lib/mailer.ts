import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import nodemailer from 'nodemailer';
import type { FastifyBaseLogger } from 'fastify';
import type { Config } from '../config';

export interface MailMessage {
  to: string;
  subject: string;
  text: string;
  html: string;
}

export interface Mailer {
  send(message: MailMessage): Promise<void>;
}

/** Guarda as mensagens em memória. Usado nos testes automatizados. */
export class MemoryMailer implements Mailer {
  readonly outbox: MailMessage[] = [];
  async send(message: MailMessage) {
    this.outbox.push(message);
  }
  lastTo(to: string) {
    return [...this.outbox].reverse().find((m) => m.to === to);
  }
}

/**
 * Sem SMTP configurado, escreve o e-mail no log, para o desenvolvedor
 * poder clicar nos links de verificação e redefinição de senha.
 */
class LogMailer implements Mailer {
  constructor(
    private readonly log: FastifyBaseLogger,
    /** Em produção o corpo nunca vai para o log: ele tem links com tokens de acesso. */
    private readonly includeBody: boolean,
  ) {}
  async send(message: MailMessage) {
    if (!this.includeBody) {
      this.log.warn({ subject: message.subject }, 'E-mail não enviado: SMTP não configurado');
      return;
    }
    this.log.info({ to: message.to, subject: message.subject }, `E-mail (modo log)\n\n${message.text}\n`);
  }
}

class SmtpMailer implements Mailer {
  private readonly transport;
  constructor(
    private readonly config: Config,
    private readonly log: FastifyBaseLogger,
  ) {
    this.transport = nodemailer.createTransport({
      host: config.SMTP_HOST,
      port: config.SMTP_PORT,
      secure: config.SMTP_PORT === 465,
      auth: config.SMTP_USER ? { user: config.SMTP_USER, pass: config.SMTP_PASSWORD } : undefined,
    });
  }
  async send(message: MailMessage) {
    try {
      await this.transport.sendMail({ from: this.config.MAIL_FROM, ...message });
    } catch (err) {
      // Uma falha de e-mail não deve derrubar a requisição do usuário.
      this.log.error({ err, to: message.to }, 'Falha ao enviar e-mail');
    }
  }
}

/** Grava cada e-mail num arquivo JSON. Usado pelos testes de ponta a ponta para abrir os links. */
class FileMailer implements Mailer {
  constructor(private readonly dir: string) {}
  async send(message: MailMessage) {
    mkdirSync(this.dir, { recursive: true });
    writeFileSync(path.join(this.dir, `${Date.now()}-${randomUUID()}.json`), JSON.stringify(message));
  }
}

export function createMailer(config: Config, log: FastifyBaseLogger): Mailer {
  if (config.MAIL_OUTBOX_DIR && !config.isProduction) return new FileMailer(config.MAIL_OUTBOX_DIR);
  if (config.SMTP_HOST) return new SmtpMailer(config, log);
  if (config.isProduction) log.warn('SMTP_HOST não configurado: nenhum e-mail será enviado.');
  return new LogMailer(log, !config.isProduction);
}
