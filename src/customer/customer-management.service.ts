import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { DatabaseService } from '../database/database.service';
import { MailService } from '../mail/mail.service';
import type { AuthenticatedAdmin } from '../admin/admin.service';
import type { CustomerRequestStatus } from '../generated/prisma/client';
import { nextTrackedStatus } from './order-details';
import { CustomerRequestStatusDto } from './customer.dto';
const transitions: Record<CustomerRequestStatus, readonly CustomerRequestStatus[]> = {
  prepared: ['received', 'cancelled'],
  received: ['shipped', 'delivered', 'cancelled'],
  preparing: [],
  ready: [],
  shipped: ['delivered', 'cancelled'],
  delivered: [],
  cancelled: [],
};
const orderConfirmationVersion = 1;
const labels: Record<CustomerRequestStatus, string> = {
  prepared: 'Demande préparée',
  received: 'Commande confirmée',
  preparing: 'Commande en préparation',
  ready: 'Commande prête au retrait',
  shipped: 'Produit expédié',
  delivered: 'Produit livré',
  cancelled: 'Demande annulée',
};
@Injectable()
export class CustomerManagementService {
  constructor(
    private readonly db: DatabaseService,
    private readonly mail: MailService,
  ) {}
  async list(page?: string, reference?: string) {
    if (page && (!/^\d{1,5}$/.test(page) || Number(page) < 1))
      throw new BadRequestException('Page invalide.');
    const current = Number(page || 1);
    const where = reference ? { id: reference } : undefined;
    const [entries, total] = await Promise.all([
      this.db.customerPreparedRequest.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
        skip: (current - 1) * 20,
        take: 20,
        select: {
          id: true,
          productName: true,
          quantity: true,
          size: true,
          color: true,
          priceXof: true,
          createdAt: true,
          processingStatus: true,
          statusVersion: true,
          statusUpdatedAt: true,
          productSlug: true,
          orderDetails: true,
          product: {
            select: {
              previewColor: true,
              media: {
                where: { state: 'ready', resourceType: 'image' },
                orderBy: { position: 'asc' },
                take: 1,
                select: { secureUrl: true },
              },
            },
          },
          account: {
            select: {
              displayName: true,
              email: true,
              emailVerifiedAt: true,
              phone: true,
              region: true,
              locality: true,
            },
          },
        },
      }),
      this.db.customerPreparedRequest.count({ where }),
    ]);
    const mailKey = ({
      id,
      orderDetails,
      statusVersion,
    }: Pick<(typeof entries)[number], 'id' | 'orderDetails' | 'statusVersion'>) =>
      `request:${id}:${orderDetails ? orderConfirmationVersion : statusVersion}`;
    const dedupes = entries.map(mailKey);
    const messages = await this.db.mailOutbox.findMany({
      where: { dedupeKey: { in: dedupes } },
      select: { dedupeKey: true, status: true },
    });
    const statuses = new Map(messages.map((m) => [m.dedupeKey, m.status]));
    return {
      items: entries.map(({ product, ...entry }) => ({
        ...entry,
        image: product?.media[0]?.secureUrl ?? null,
        productPreviewColor: product?.previewColor ?? null,
        notificationStatus: statuses.get(mailKey(entry)) ?? 'none',
      })),
      total,
      page: current,
      mailConfigured: this.mail.configured(),
    };
  }
  async update(auth: AuthenticatedAdmin, id: string, dto: CustomerRequestStatusDto) {
    return this.db.$transaction(async (tx) => {
      const adminSession = await tx.adminSession.findFirst({
        where: { id: auth.sessionId, expiresAt: { gt: new Date() }, account: { active: true } },
      });
      if (!adminSession) throw new UnauthorizedException('Session expirée.');
      await tx.$queryRaw`SELECT id FROM gainde_v1.customer_prepared_requests WHERE id = ${id}::uuid FOR UPDATE`;
      const entry = await tx.customerPreparedRequest.findUnique({
        where: { id },
        include: { account: true },
      });
      if (!entry) throw new NotFoundException('Demande introuvable.');
      if (entry.statusVersion !== dto.version)
        throw new ConflictException('Cette demande a changé. Rechargez la liste.');
      const order = entry.orderDetails as { fulfillment: 'pickup' | 'delivery' } | null;
      const allowed = order
        ? dto.status === nextTrackedStatus(entry.processingStatus, order.fulfillment) ||
          (dto.status === 'cancelled' &&
            !['cancelled', 'delivered'].includes(entry.processingStatus))
        : transitions[entry.processingStatus].includes(dto.status);
      if (!allowed) throw new BadRequestException('Transition impossible.');
      const version = entry.statusVersion + 1;
      await tx.customerPreparedRequest.update({
        where: { id },
        data: {
          processingStatus: dto.status,
          statusVersion: version,
          statusUpdatedAt: new Date(),
          statusUpdatedBy: auth.user.id,
        },
      });
      let notification: 'queued' | 'unverified' | 'unconfigured' = 'unconfigured';
      const statusLabel =
        order?.fulfillment === 'pickup' && dto.status === 'delivered'
          ? 'Commande retirée'
          : labels[dto.status];
      if (order && dto.status !== 'received') return { ok: true, notification: 'none' };
      if (this.mail.configured() && !entry.account.emailVerifiedAt) notification = 'unverified';
      else if (this.mail.configured()) {
        await this.mail.enqueue(tx, {
          accountId: entry.accountId,
          kind: 'request_status',
          dedupeKey: `request:${id}:${order ? orderConfirmationVersion : version}`,
          expiresAt: new Date(Date.now() + 24 * 3600000),
          message: {
            to: entry.account.email,
            subject: `${statusLabel} — Gaindé Sportif`,
            text: `Bonjour ${entry.account.displayName},\n\nNotre équipe confirme : ${statusLabel.toLowerCase()}.\n\nRéférence : ${entry.id}\nProduit : ${entry.productName}\nQuantité : ${entry.quantity}${entry.size ? `\nTaille : ${entry.size}` : ''}${entry.color ? `\nCouleur : ${entry.color}` : ''}\n\nRetrouvez le suivi dans votre espace : ${this.mail.siteUrl()}/compte?onglet=requests\nPour toute question, poursuivez votre échange WhatsApp avec notre équipe.\n\nGaindé Sportif`,
          },
        });
        notification = 'queued';
      }
      return { ok: true, notification };
    });
  }
}
