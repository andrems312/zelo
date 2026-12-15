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
  constructor(private readonly log: FastifyBaseLogger) {}
  async send(message: MailMessage) {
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

export function createMailer(config: Config, log: FastifyBaseLogger): Mailer {
  return config.SMTP_HOST ? new SmtpMailer(config, log) : new LogMailer(log);
}
