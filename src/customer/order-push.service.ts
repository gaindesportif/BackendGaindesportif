import {
  BadRequestException,
  Injectable,
  OnModuleDestroy,
  OnModuleInit,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash } from 'node:crypto';
import { sendNotification, WebPushError, type RequestOptions } from 'web-push';
import { DatabaseService } from '../database/database.service';
import type { Prisma } from '../generated/prisma/client';

import { allowedEndpoint } from '../editorial/media-push.service';
import type { AuthenticatedAdmin } from '../admin/admin.service';
const encoded = /^[A-Za-z0-9_-]+$/;
const digest = (endpoint: string) => createHash('sha256').update(endpoint).digest('hex');

type Claim = { requestId: string; subscriptionId: string; attempts: number };

/** File de notifications par navigateur administrateur. */
@Injectable()
export class OrderPushService implements OnModuleInit, OnModuleDestroy {
  private timer?: ReturnType<typeof setInterval>;
  private sending?: Promise<void>;

  constructor(
    private readonly db: DatabaseService,
    private readonly config: ConfigService,
  ) {}

  private get vapid(): RequestOptions['vapidDetails'] {
    const publicKey = this.config.get<string>('MEDIA_PUSH_PUBLIC_KEY');
    const privateKey = this.config.get<string>('MEDIA_PUSH_PRIVATE_KEY');
    const subject = this.config.get<string>('MEDIA_PUSH_SUBJECT');
    if (publicKey && privateKey && subject) return { publicKey, privateKey, subject };
  }

  async configuration(admin: AuthenticatedAdmin) {
    const subscriptions = await this.db.orderPushSubscription.count({
      where: { adminId: admin.user.id },
    });
    return { publicKey: this.vapid?.publicKey ?? null, subscriptions };
  }

  async status(admin: AuthenticatedAdmin, endpoint: string) {
    if (!allowedEndpoint(endpoint)) return { enabled: false };
    const subscription = await this.db.orderPushSubscription.findFirst({
      where: { id: digest(endpoint), adminId: admin.user.id },
      select: { id: true },
    });
    return { enabled: Boolean(subscription) };
  }

  async subscribe(admin: AuthenticatedAdmin, endpoint: string, auth: string, p256dh: string) {
    if (!this.vapid) throw new ServiceUnavailableException('Notifications indisponibles.');
    if (
      !allowedEndpoint(endpoint) ||
      !encoded.test(auth) ||
      !encoded.test(p256dh) ||
      auth.length !== 22 ||
      p256dh.length !== 87 ||
      Buffer.from(p256dh, 'base64url')[0] !== 4
    ) {
      throw new BadRequestException('Abonnement Web Push invalide.');
    }
    const id = digest(endpoint);
    await this.db.$transaction(async (tx) => {
      await tx.$executeRaw`
        INSERT INTO gainde_v1.order_push_subscriptions (id, admin_id, endpoint, auth, p256dh)
        VALUES (${id}, ${admin.user.id}::uuid, ${endpoint}, ${auth}, ${p256dh})
        ON CONFLICT (id) DO UPDATE SET
          admin_id = EXCLUDED.admin_id,
          auth = EXCLUDED.auth,
          p256dh = EXCLUDED.p256dh
        WHERE order_push_subscriptions.admin_id = EXCLUDED.admin_id
           OR order_push_subscriptions.auth = EXCLUDED.auth
      `;
      const owner = await tx.orderPushSubscription.findUnique({
        where: { id },
        select: { adminId: true },
      });
      if (owner?.adminId !== admin.user.id)
        throw new BadRequestException('Cet abonnement existe déjà avec une autre clé.');
    });
  }

  async unsubscribe(admin: AuthenticatedAdmin, endpoint: string) {
    if (allowedEndpoint(endpoint))
      await this.db.orderPushSubscription.deleteMany({
        where: { id: digest(endpoint), adminId: admin.user.id },
      });
  }

  async enqueue(tx: Prisma.TransactionClient, requestId: string) {
    if (!this.vapid) return;
    await tx.$executeRaw`
      INSERT INTO gainde_v1.order_push_deliveries (request_id, subscription_id, expires_at)
      SELECT ${requestId}::uuid, s.id, now() + interval '24 hours'
      FROM gainde_v1.order_push_subscriptions s
      JOIN gainde_v1.admin_accounts a ON a.id = s.admin_id AND a.active
      ON CONFLICT DO NOTHING
    `;
  }

  onModuleInit() {
    if (this.vapid && this.config.get('NODE_ENV') !== 'test') {
      this.timer = setInterval(() => void this.dispatch().catch(() => undefined), 15000);
      this.timer.unref();
    }
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
    return this.sending;
  }

  dispatch() {
    if (!this.sending)
      this.sending = this.sendBatch().finally(() => {
        this.sending = undefined;
      });
    return this.sending;
  }

  private async sendBatch() {
    const vapidDetails = this.vapid;
    if (!vapidDetails) return;
    await this.db.orderPushDelivery.deleteMany({ where: { expiresAt: { lte: new Date() } } });
    const jobs = await this.db.$queryRaw<Claim[]>`
      WITH ready AS (
        SELECT request_id, subscription_id FROM gainde_v1.order_push_deliveries
        WHERE next_attempt_at <= now() AND expires_at > now()
        ORDER BY next_attempt_at
        LIMIT 20 FOR UPDATE SKIP LOCKED
      )
      UPDATE gainde_v1.order_push_deliveries AS d
      SET next_attempt_at = now() + interval '2 minutes', attempts = d.attempts + 1
      FROM ready WHERE d.request_id = ready.request_id AND d.subscription_id = ready.subscription_id
      RETURNING d.request_id AS "requestId", d.subscription_id AS "subscriptionId", d.attempts
    `;
    await Promise.all(
      jobs.map(async ({ requestId, subscriptionId, attempts }) => {
        const where = { requestId, subscriptionId, attempts };
        const job = await this.db.orderPushDelivery.findFirst({
          where,
          include: {
            subscription: { include: { admin: { select: { active: true } } } },
          },
        });
        if (!job) return;
        const { subscription } = job;
        if (subscription.admin.active && allowedEndpoint(subscription.endpoint)) {
          try {
            await sendNotification(
              {
                endpoint: subscription.endpoint,
                keys: { p256dh: subscription.p256dh, auth: subscription.auth },
              },
              JSON.stringify({
                title: 'Nouvelle demande boutique',
                path: '/administration/demandes',
              }),
              {
                vapidDetails,
                TTL: Math.max(0, Math.floor((job.expiresAt.getTime() - Date.now()) / 1000)),
                timeout: 8000,
              },
            );
          } catch (error) {
            const status = error instanceof WebPushError ? error.statusCode : 0;
            if (status === 404 || status === 410) {
              await this.db.orderPushSubscription.deleteMany({
                where: { id: subscriptionId, auth: subscription.auth },
              });
              return;
            }
            if (attempts < 5 && (!status || status >= 500 || status === 429)) {
              await this.db.orderPushDelivery.updateMany({
                where,
                data: { nextAttemptAt: new Date(Date.now() + 60000 * 2 ** attempts) },
              });
              return;
            }
          }
        }
        await this.db.orderPushDelivery.deleteMany({ where });
      }),
    );
  }
}
