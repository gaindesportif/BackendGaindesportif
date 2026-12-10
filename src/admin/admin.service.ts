import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { createHash, randomBytes } from 'node:crypto';
import { DatabaseService } from '../database/database.service';
import { findAdminByUsername } from './admin-username';
import { CreateAccountDto, UpdateAccountDto } from './admin.dto';
import { hashPassword, verifyPassword } from './password';
import type { AdminAccount, Prisma } from '../generated/prisma/client';

export type AdminUser = Pick<
  AdminAccount,
  'id' | 'username' | 'displayName' | 'role' | 'active' | 'createdAt'
>;
export type AuthenticatedAdmin = { user: AdminUser; sessionId: string };
const safeFields = {
  id: true,
  username: true,
  displayName: true,
  role: true,
  active: true,
  createdAt: true,
} as const;
const digest = (value: string) => createHash('sha256').update(value).digest('hex');
@Injectable()
export class AdminService {
  private dummyHash: Promise<string> | undefined;
  constructor(private readonly db: DatabaseService) {}
  async login(username: string, password: string) {
    const account = await findAdminByUsername(this.db, username);
    this.dummyHash ??= hashPassword(randomBytes(32).toString('hex'));
    const valid = await verifyPassword(password, account?.passwordHash ?? (await this.dummyHash));
    if (!account || !valid || !account.active)
      throw new UnauthorizedException('Identifiants incorrects.');
    const token = randomBytes(32).toString('base64url');
    const expiresAt = new Date(Date.now() + 8 * 60 * 60 * 1000);
    await this.db.$transaction(async (tx) => {
      const latest = await this.lockAccount(tx, account.id);
      if (
        !latest?.active ||
        latest.passwordHash !== account.passwordHash ||
        latest.username !== account.username
      )
        throw new UnauthorizedException('Identifiants incorrects.');
      await tx.adminSession.create({
        data: { tokenHash: digest(token), accountId: account.id, expiresAt },
      });
    });
    return { token, expiresAt, user: this.safe(account) };
  }
  async authenticate(token: string): Promise<AuthenticatedAdmin> {
    if (!/^[\w-]{43}$/.test(token)) throw new UnauthorizedException('Session requise.');
    const session = await this.db.adminSession.findUnique({
      where: { tokenHash: digest(token) },
      include: { account: true },
    });
    if (!session || session.expiresAt.getTime() <= Date.now() || !session.account.active)
      throw new UnauthorizedException('Session expirée.');
    return { user: this.safe(session.account), sessionId: session.id };
  }
  async logout(sessionId: string) {
    await this.db.adminSession.deleteMany({ where: { id: sessionId } });
  }
  changePassword(auth: AuthenticatedAdmin, current: string, password: string) {
    return this.changeCredentials(auth, current, { password });
  }
  async changeUsername(auth: AuthenticatedAdmin, current: string, username: string) {
    this.owner(auth);
    try {
      await this.changeCredentials(auth, current, { username });
    } catch (error) {
      if (isDuplicate(error)) throw new ConflictException('Cet identifiant existe déjà.');
      throw error;
    }
  }
  private async changeCredentials(
    auth: AuthenticatedAdmin,
    current: string,
    change: { username: string } | { password: string },
  ) {
    await this.db.$transaction(async (tx) => {
      const account = await this.lockAccount(tx, auth.user.id);
      const session = await tx.adminSession.findFirst({
        where: { id: auth.sessionId, accountId: auth.user.id, expiresAt: { gt: new Date() } },
        select: { id: true },
      });
      if (!account?.active || !session) throw new UnauthorizedException('Session expirée.');
      if ('username' in change && account.role !== 'owner')
        throw new ForbiddenException('Accès propriétaire requis.');
      if (!(await verifyPassword(current, account.passwordHash)))
        throw new BadRequestException('Mot de passe actuel incorrect.');
      if ('username' in change && change.username === account.username) return;
      const data =
        'username' in change ? change : { passwordHash: await hashPassword(change.password) };
      await tx.adminAccount.update({ where: { id: auth.user.id }, data });
      await tx.adminSession.deleteMany({
        where: { accountId: auth.user.id, id: { not: auth.sessionId } },
      });
    });
  }
  owner(auth: AuthenticatedAdmin) {
    if (auth.user.role !== 'owner') throw new ForbiddenException('Accès propriétaire requis.');
  }
  listAccounts(auth: AuthenticatedAdmin) {
    this.owner(auth);
    return this.db.adminAccount.findMany({ select: safeFields, orderBy: { createdAt: 'asc' } });
  }
  async createAccount(auth: AuthenticatedAdmin, dto: CreateAccountDto) {
    this.owner(auth);
    try {
      return await this.db.adminAccount.create({
        data: {
          username: dto.username,
          displayName: dto.displayName,
          passwordHash: await hashPassword(dto.password),
        },
        select: safeFields,
      });
    } catch (error) {
      if (isDuplicate(error)) throw new ConflictException('Cet identifiant existe déjà.');
      throw error;
    }
  }
  async updateAccount(auth: AuthenticatedAdmin, id: string, dto: UpdateAccountDto) {
    this.owner(auth);
    const passwordHash = dto.password ? await hashPassword(dto.password) : undefined;
    return this.db.$transaction(async (tx) => {
      const account = await this.lockAccount(tx, id);
      if (!account || account.role !== 'admin')
        throw new ForbiddenException('Ce compte ne peut pas être modifié ici.');
      const updated = await tx.adminAccount.update({
        where: { id },
        data: { displayName: dto.displayName, active: dto.active, passwordHash },
        select: safeFields,
      });
      if (passwordHash || dto.active === false)
        await tx.adminSession.deleteMany({ where: { accountId: id } });
      return updated;
    });
  }
  async deleteAccount(auth: AuthenticatedAdmin, id: string) {
    this.owner(auth);
    await this.db.$transaction(async (tx) => {
      const account = await this.lockAccount(tx, id);
      if (!account) return;
      if (account.role !== 'admin')
        throw new ForbiddenException('Ce compte ne peut pas être supprimé ici.');
      // PostgreSQL supprime aussi les sessions et les abonnements Web Push du compte.
      await tx.adminAccount.delete({ where: { id } });
    });
  }
  private async lockAccount(tx: Prisma.TransactionClient, id: string) {
    const [account] = await tx.$queryRaw<
      Array<Pick<AdminAccount, 'active' | 'passwordHash' | 'role' | 'username'>>
    >`
      SELECT active, password_hash AS "passwordHash", role::text AS role, username
      FROM gainde_v1.admin_accounts WHERE id = ${id}::uuid FOR UPDATE
    `;
    return account;
  }
  private safe(account: AdminUser): AdminUser {
    return {
      id: account.id,
      username: account.username,
      displayName: account.displayName,
      role: account.role,
      active: account.active,
      createdAt: account.createdAt,
    };
  }
}
export function isDuplicate(error: unknown): boolean {
  return !!error && typeof error === 'object' && 'code' in error && error.code === 'P2002';
}
