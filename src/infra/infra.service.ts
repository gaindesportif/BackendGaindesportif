import {
  BadRequestException,
  ConflictException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { createHash, randomBytes } from 'node:crypto';
import { hashPassword, verifyPassword } from '../admin/password';
import { isDuplicate } from '../admin/admin.service';
import { DatabaseService } from '../database/database.service';
import type { InfraAccount, InfraWorkspace, Prisma } from '../generated/prisma/client';
import { GENERIC_RESET_MESSAGE, MailService } from '../mail/mail.service';
import { infraTokenPattern, type InfraRegisterDto, type InfraResetDto } from './infra.dto';

const sessionLifetime = 7 * 24 * 60 * 60 * 1000;
const resetLifetime = 30 * 60 * 1000;
const resetKind = 'infra_reset_password';
const makeToken = () => randomBytes(32).toString('base64url');
const digest = (value: string) => createHash('sha256').update(value).digest('hex');
const invalidReset = () => new BadRequestException('Ce lien est expiré, invalide ou déjà utilisé.');
type AccountWithWorkspace = InfraAccount & { workspace: InfraWorkspace | null };

@Injectable()
export class InfraService {
  private dummyHash?: Promise<string>;

  constructor(
    private readonly db: DatabaseService,
    private readonly mail: MailService,
  ) {}

  async register({ email, displayName, password }: InfraRegisterDto) {
    const passwordHash = await hashPassword(password);
    try {
      return await this.db.$transaction(async (tx) => {
        const account = await tx.infraAccount.create({
          data: { email, displayName, passwordHash, workspace: { create: {} } },
          include: { workspace: true },
        });
        return this.createSession(tx, account);
      });
    } catch (error) {
      if (isDuplicate(error)) throw new ConflictException('Cette adresse a déjà un compte Infra.');
      throw error;
    }
  }

  async login(email: string, password: string) {
    const account = await this.db.infraAccount.findUnique({ where: { email } });
    const hash = account?.passwordHash ?? (await (this.dummyHash ??= hashPassword(makeToken())));
    if (!(await verifyPassword(password, hash)) || !account)
      throw new UnauthorizedException('Adresse e-mail ou mot de passe incorrect.');
    return this.db.$transaction(async (tx) => {
      const current = await this.lockAccount(tx, account.id);
      if (!current || current.passwordHash !== account.passwordHash)
        throw new UnauthorizedException('Adresse e-mail ou mot de passe incorrect.');
      return this.createSession(tx, current);
    });
  }

  async authenticate(authorization?: string) {
    const token = this.sessionToken(authorization);
    const session = await this.db.infraSession.findUnique({
      where: { tokenHash: digest(token) },
      include: { account: { include: { workspace: true } } },
    });
    if (!session || session.expiresAt.getTime() <= Date.now())
      throw new UnauthorizedException('Session expirée.');
    return this.profile(session.account);
  }

  async logout(authorization?: string) {
    const token = this.sessionToken(authorization);
    await this.db.infraSession.deleteMany({ where: { tokenHash: digest(token) } });
  }

  async forgot(email: string) {
    this.mail.requireConfigured();
    const account = await this.db.infraAccount.findUnique({
      where: { email },
      select: { id: true },
    });
    if (account)
      await this.db.$transaction(async (tx) => {
        const current = await this.lockAccount(tx, account.id);
        if (!current) return;
        const recent = await tx.infraResetToken.findFirst({
          where: { accountId: current.id, createdAt: { gt: new Date(Date.now() - 60000) } },
          select: { id: true },
        });
        if (recent) return;
        await tx.infraResetToken.deleteMany({ where: { accountId: current.id } });
        await this.cancelResetMail(tx, current.id);
        const token = makeToken();
        const expiresAt = new Date(Date.now() + resetLifetime);
        const entry = await tx.infraResetToken.create({
          data: { accountId: current.id, tokenHash: digest(token), expiresAt },
        });
        const link = new URL('/infra/reinitialiser', this.mail.siteUrl());
        link.hash = new URLSearchParams({ token }).toString();
        await this.mail.enqueue(tx, {
          infraAccountId: current.id,
          kind: resetKind,
          dedupeKey: `infra-reset:${entry.id}`,
          expiresAt,
          message: {
            to: current.email,
            subject: 'Réinitialisez votre mot de passe Gaindé Infra',
            text: `Bonjour ${current.displayName},\n\nPour réinitialiser votre mot de passe Gaindé Infra, ouvrez ce lien valable 30 minutes.\n${link.href}\n\nSi vous n’avez pas fait cette demande, vous pouvez ignorer cet e-mail.`,
          },
        });
      });
    return { message: GENERIC_RESET_MESSAGE };
  }

  async reset({ token, newPassword }: InfraResetDto) {
    const original = await this.db.infraResetToken.findUnique({
      where: { tokenHash: digest(token) },
      select: { id: true, accountId: true, expiresAt: true },
    });
    if (!original || original.expiresAt.getTime() <= Date.now()) throw invalidReset();
    const passwordHash = await hashPassword(newPassword);
    await this.db.$transaction(async (tx) => {
      if (!(await this.lockAccount(tx, original.accountId))) throw invalidReset();
      const used = await tx.infraResetToken.deleteMany({
        where: { id: original.id, expiresAt: { gt: new Date() } },
      });
      if (!used.count) throw invalidReset();
      await tx.infraAccount.update({
        where: { id: original.accountId },
        data: { passwordHash },
      });
      await tx.infraResetToken.deleteMany({ where: { accountId: original.accountId } });
      await tx.infraSession.deleteMany({ where: { accountId: original.accountId } });
      await this.cancelResetMail(tx, original.accountId);
    });
  }

  private sessionToken(authorization?: string) {
    const token = authorization?.startsWith('Bearer ') ? authorization.slice(7) : '';
    if (!infraTokenPattern.test(token)) throw new UnauthorizedException('Session requise.');
    return token;
  }

  private profile(account: AccountWithWorkspace) {
    if (!account.workspace) throw new UnauthorizedException('Espace indisponible.');
    return {
      user: { id: account.id, displayName: account.displayName, email: account.email },
      workspace: { id: account.workspace.id, createdAt: account.workspace.createdAt },
    };
  }

  private async createSession(tx: Prisma.TransactionClient, account: AccountWithWorkspace) {
    const token = makeToken();
    const now = new Date();
    const expiresAt = new Date(now.getTime() + sessionLifetime);
    await tx.infraSession.deleteMany({ where: { accountId: account.id, expiresAt: { lte: now } } });
    await tx.infraSession.create({
      data: { accountId: account.id, tokenHash: digest(token), expiresAt },
    });
    return { ...this.profile(account), token, expiresAt };
  }

  private async lockAccount(tx: Prisma.TransactionClient, id: string) {
    const locked = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM gainde_v1.infra_accounts WHERE id = ${id}::uuid FOR UPDATE
    `;
    if (!locked.length) return null;
    return tx.infraAccount.findUnique({ where: { id }, include: { workspace: true } });
  }

  private cancelResetMail(tx: Prisma.TransactionClient, infraAccountId: string) {
    return tx.mailOutbox.updateMany({
      where: { infraAccountId, kind: resetKind, status: { in: ['queued', 'sending'] } },
      data: { status: 'cancelled', payload: null, leaseUntil: null },
    });
  }
}
