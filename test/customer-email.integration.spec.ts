import 'reflect-metadata';
import { Test } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import type { INestApplication } from '@nestjs/common';
import { SMTPServer } from 'smtp-server';
import { generateVAPIDKeys, sendNotification } from 'web-push';
import { OrderPushService } from '../src/customer/order-push.service';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import request from 'supertest';
import { configureApp } from '../src/bootstrap';
import { DatabaseService } from '../src/database/database.service';
import { MailService } from '../src/mail/mail.service';
import { CustomerService } from '../src/customer/customer.service';
import { CustomerManagementService } from '../src/customer/customer-management.service';
import { hashPassword } from '../src/admin/password';
jest.mock('web-push', () => ({
  ...jest.requireActual('web-push'),
  sendNotification: jest.fn().mockResolvedValue({ statusCode: 201 }),
}));
const testUrl = process.env.DATABASE_TEST_URL;
const run = testUrl ? describe : describe.skip;
const password = 'local-mail-test-password-123';
run('E-mails clients : HTTP, PostgreSQL et véritable SMTP local', () => {
  let app: INestApplication,
    db: DatabaseService,
    mail: MailService,
    customers: CustomerService,
    management: CustomerManagementService,
    smtp: SMTPServer;
  const received: string[] = [];
  const ids: string[] = [];
  const infraIds: string[] = [];
  const admins: string[] = [];
  const products: string[] = [];
  let rejected = false;
  const previous: Record<string, string | undefined> = {};
  beforeAll(async () => {
    const target = new URL(testUrl!);
    if (
      !['localhost', '127.0.0.1', '::1', 'postgres'].includes(target.hostname) ||
      !target.pathname.includes('test')
    )
      throw new Error('Base locale de test requise');
    const vapid = generateVAPIDKeys();
    const values: Record<string, string> = {
      MEDIA_PUSH_PUBLIC_KEY: vapid.publicKey,
      MEDIA_PUSH_PRIVATE_KEY: vapid.privateKey,
      MEDIA_PUSH_SUBJECT: 'mailto:sender@example.test',
      NODE_ENV: 'test',
      DATABASE_URL: testUrl!,
      DIRECT_URL: testUrl!,
      MAIL_ENABLED: 'true',
      SMTP_HOST: '::1',
      SMTP_PORT: '1025',
      MAIL_FROM: 'support@gaindesportif.com',
      ORDER_ALERT_EMAIL: 'commercial@example.test',
      MAIL_ENCRYPTION_KEY: randomBytes(32).toString('base64'),
      CUSTOMER_SITE_URL: 'http://localhost:3100',
    };
    for (const [key, value] of Object.entries(values)) {
      previous[key] = process.env[key];
      process.env[key] = value;
    }
    for (const key of ['SMTP_PASSWORD', 'SMTP_USER']) {
      previous[key] = process.env[key];
      delete process.env[key];
    }
    smtp = new SMTPServer({
      authOptional: true,
      disabledCommands: ['AUTH', 'STARTTLS'],
      logger: false,
      onData(stream, _session, callback) {
        const chunks: Buffer[] = [];
        stream.on('data', (chunk: Buffer) => chunks.push(chunk));
        stream.on('end', () => {
          if (rejected) {
            callback(new Error('temporary test rejection'));
            return;
          }
          received.push(
            Buffer.concat(chunks)
              .toString()
              .replace(/=\r?\n/g, '')
              .replace(/=3D/g, '='),
          );
          callback();
        });
      },
    });
    await new Promise<void>((resolve, reject) => {
      smtp.once('error', reject);
      smtp.listen(1025, '::1', resolve);
    });
    const { AppModule } = await import('../src/app.module');
    const mod = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(DatabaseService)
      .useValue(new DatabaseService(new ConfigService({ DATABASE_URL: testUrl })))
      .compile();
    app = mod.createNestApplication({ bodyParser: false });
    configureApp(app);
    await app.init();
    db = app.get(DatabaseService);
    mail = app.get(MailService);
    customers = app.get(CustomerService);
    management = app.get(CustomerManagementService);
  }, 30000);
  afterAll(async () => {
    if (db) {
      await db.customerAccount.deleteMany({ where: { id: { in: ids } } });
      await db.infraAccount.deleteMany({ where: { id: { in: infraIds } } });
      await db.adminAccount.deleteMany({ where: { id: { in: admins } } });
      await db.productMedia.deleteMany({ where: { productId: { in: products } } });
      await db.product.deleteMany({ where: { id: { in: products } } });
    }
    await app?.close();
    if (smtp) await new Promise<void>((resolve) => smtp.close(resolve));
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }, 30000);
  const create = async () => {
    const result = await customers.register({
      email: `email-${randomUUID()}@example.test`,
      displayName: 'Client recette locale',
      password,
      consent: true,
    });
    ids.push(result.user.id);
    return result;
  };
  const token = () => {
    const value = received.at(-1)?.match(/#token=([A-Za-z0-9_-]{43})/);
    if (!value) throw new Error('Lien local absent');
    return value[1];
  };
  it('ouvre un espace Infra isolé puis révoque les accès après une récupération par SMTP', async () => {
    const account = await create();
    const payload = {
      email: account.user.email,
      displayName: 'Exploitant de test',
      password: 'M6test',
    };
    const server = request(app.getHttpServer());
    const route = '/api/v1/infra/auth';
    await server
      .post(route + '/register')
      .send({ ...payload, password: 'M5tes' })
      .expect(400);
    const registered = await server
      .post(route + '/register')
      .send(payload)
      .expect(201);
    const infra = registered.body;
    infraIds.push(infra.user.id);
    expect(infra.user.id).not.toBe(account.user.id);
    await server
      .post(route + '/register')
      .send({ ...payload, email: payload.email.toUpperCase() })
      .expect(409);
    expect(await db.infraWorkspace.count({ where: { ownerId: infra.user.id } })).toBe(1);
    await server.get(route + '/me').expect(401);
    await server
      .get(route + '/me')
      .auth(account.token, { type: 'bearer' })
      .expect(401);
    const privateSpace = await server
      .get(route + '/me')
      .auth(infra.token, { type: 'bearer' })
      .expect(200);
    expect(privateSpace.body).toEqual({ user: infra.user, workspace: infra.workspace });
    const unknown = await server
      .post(route + '/forgot')
      .send({ email: 'inconnu@example.test' })
      .expect(200);
    const known = await server
      .post(route + '/forgot')
      .send({ email: infra.user.email })
      .expect(200);
    expect(known.body).toEqual(unknown.body);
    const entry = await db.mailOutbox.findFirstOrThrow({
      where: { infraAccountId: infra.user.id },
    });
    expect(entry.accountId).toBeNull();
    expect(entry.payload).not.toContain(infra.user.email);
    await mail.processPending();
    expect(received.at(-1)).toContain('/infra/reinitialiser#token=');
    const body = { token: token(), newPassword: 'M9test' };
    await server
      .post(route + '/reset')
      .send({ ...body, newPassword: 'M5tes' })
      .expect(400);
    await server
      .post(route + '/reset')
      .send(body)
      .expect(204);
    await server
      .post(route + '/reset')
      .send(body)
      .expect(400);
    await server
      .get(route + '/me')
      .auth(infra.token, { type: 'bearer' })
      .expect(401);
    await server
      .post(route + '/login')
      .send({ email: infra.user.email, password: payload.password })
      .expect(401);
    const login = await server
      .post(route + '/login')
      .send({
        email: infra.user.email.toUpperCase(),
        password: body.newPassword,
      })
      .expect(200);
    expect(login.body.workspace).toEqual(infra.workspace);
    await server
      .post(route + '/logout')
      .auth(login.body.token, { type: 'bearer' })
      .expect(204);
    await server
      .get(route + '/me')
      .auth(login.body.token, { type: 'bearer' })
      .expect(401);
    await expect(customers.authenticate(account.token)).resolves.toHaveProperty(
      'user.id',
      account.user.id,
    );
  });

  it('expédie une confirmation chiffrée en file, sans exposer le jeton, puis confirme une seule fois', async () => {
    const account = await create();
    expect(account.verificationQueued).toBe(true);
    expect(account.user.emailVerifiedAt).toBeNull();
    const pending = await db.mailOutbox.findFirstOrThrow({ where: { accountId: account.user.id } });
    expect(pending.payload).not.toContain('token=');
    expect(pending.payload).not.toContain(account.user.email);
    await mail.verify();
    await Promise.all([mail.processPending(), mail.processPending()]);
    expect(received.at(-1)).toContain('/compte/confirmer-email#token=');
    const value = token();
    expect(JSON.stringify(account)).not.toContain(value);
    const stored = await db.customerEmailToken.findFirstOrThrow({
      where: { accountId: account.user.id },
    });
    expect(stored.tokenHash).toBe(createHash('sha256').update(value).digest('hex'));
    await request(app.getHttpServer())
      .post('/api/v1/customer/auth/verify')
      .send({ token: value })
      .expect(200);
    await request(app.getHttpServer())
      .post('/api/v1/customer/auth/verify')
      .send({ token: value })
      .expect(400);
    expect(
      (await db.customerAccount.findUniqueOrThrow({ where: { id: account.user.id } }))
        .emailVerifiedAt,
    ).not.toBeNull();
    expect(
      (await db.mailOutbox.findUniqueOrThrow({ where: { id: pending.id } })).payload,
    ).toBeNull();
  });
  it('oublie sans énumérer les comptes, limite les renvois, réinitialise et révoque toutes les sessions', async () => {
    const account = await create();
    await mail.processPending();
    expect(await customers.forgot('absent@example.test')).toEqual(
      await customers.forgot(account.user.email),
    );
    const count = await db.mailOutbox.count({
      where: { accountId: account.user.id, kind: 'reset_password' },
    });
    await customers.forgot(account.user.email);
    expect(
      await db.mailOutbox.count({ where: { accountId: account.user.id, kind: 'reset_password' } }),
    ).toBe(count);
    await mail.processPending();
    const value = token();
    expect(received.at(-1)).toContain('/compte/reinitialiser#token=');
    await request(app.getHttpServer())
      .post('/api/v1/customer/auth/reset')
      .send({ token: value, newPassword: 'another-local-password-456' })
      .expect(200);
    await expect(customers.authenticate(account.token)).rejects.toThrow();
    await expect(customers.resetPassword(value, password)).rejects.toThrow();
    await expect(
      customers.login(account.user.email, 'another-local-password-456'),
    ).resolves.toHaveProperty('token');
    expect(
      (await db.customerAccount.findUniqueOrThrow({ where: { id: account.user.id } }))
        .emailVerifiedAt,
    ).not.toBeNull();
  });
  it('refuse liens expirés, mauvaise finalité et champs arbitraires sans modifier le mot de passe', async () => {
    const account = await create();
    await mail.processPending();
    const value = token();
    await expect(customers.resetPassword(value, password)).rejects.toThrow();
    await db.customerEmailToken.updateMany({
      where: { accountId: account.user.id },
      data: { expiresAt: new Date(0) },
    });
    await expect(customers.verifyEmail(value)).rejects.toThrow();
    await request(app.getHttpServer())
      .post('/api/v1/customer/auth/reset')
      .send({ token: 'x'.repeat(43), newPassword: password, role: 'owner' })
      .expect(400);
    await expect(customers.login(account.user.email, password)).resolves.toHaveProperty('token');
  });
  it('remplace un lien précédent et invalide les liens de réinitialisation après changement du mot de passe', async () => {
    const account = await create();
    await customers.forgot(account.user.email);
    await mail.processPending();
    const first = token();
    await db.customerEmailToken.updateMany({
      where: { accountId: account.user.id, purpose: 'reset_password' },
      data: { createdAt: new Date(Date.now() - 120000) },
    });
    await customers.forgot(account.user.email);
    await mail.processPending();
    const second = token();
    expect(second).not.toBe(first);
    await expect(customers.resetPassword(first, password)).rejects.toThrow();
    await customers.changePassword(
      await customers.authenticate(account.token),
      password,
      'modified-local-password-456',
    );
    await expect(customers.resetPassword(second, password)).rejects.toThrow();
  });
  it('réessaie une panne SMTP, empêche les doublons et annule les messages expirés', async () => {
    const account = await create();
    rejected = true;
    await mail.processPending();
    rejected = false;
    const item = await db.mailOutbox.findFirstOrThrow({ where: { accountId: account.user.id } });
    expect(item.status).toBe('queued');
    expect(item.attempts).toBe(1);
    expect(item.lastError).toBe('smtp_delivery_failed');
    expect(item.payload).toBeTruthy();
    await db.mailOutbox.update({ where: { id: item.id }, data: { availableAt: new Date(0) } });
    const before = received.length;
    await mail.processPending();
    await mail.processPending();
    expect(received.length).toBe(before + 1);
    await customers.forgot(account.user.email);
    await db.mailOutbox.updateMany({
      where: { accountId: account.user.id, status: 'queued' },
      data: { expiresAt: new Date(0) },
    });
    await mail.processPending();
    expect(received.length).toBe(before + 1);
    expect(
      await db.mailOutbox.count({
        where: { accountId: account.user.id, status: 'cancelled', payload: null },
      }),
    ).toBe(1);
  });
  it('réserve les statuts à l’administration, exige la confirmation et la version, envoie au client vérifié', async () => {
    const account = await create();
    await mail.processPending();
    await customers.verifyEmail(token());
    const admin = await db.adminAccount.create({
      data: {
        username: `localmail-${randomUUID()}`,
        displayName: 'Équipe recette',
        passwordHash: await hashPassword(password),
        role: 'admin',
      },
    });
    admins.push(admin.id);
    const bearer = randomBytes(32).toString('base64url');
    const session = await db.adminSession.create({
      data: {
        accountId: admin.id,
        tokenHash: createHash('sha256').update(bearer).digest('hex'),
        expiresAt: new Date(Date.now() + 60000),
      },
    });
    const auth = { user: admin, sessionId: session.id };
    const entry = await db.customerPreparedRequest.create({
      data: {
        accountId: account.user.id,
        requestKey: randomUUID(),
        payloadHash: 'a'.repeat(64),
        productName: 'Article synthétique',
        productSlug: 'recette-email',
        quantity: 1,
        priceXof: 1000,
      },
    });
    const url = `/api/v1/admin/customer-requests/${entry.id}/status`;
    await request(app.getHttpServer())
      .get('/api/v1/admin/customer-requests')
      .auth(account.token, { type: 'bearer' })
      .expect(401);
    await request(app.getHttpServer())
      .patch(url)
      .auth(bearer, { type: 'bearer' })
      .send({ status: 'received', version: 0, confirmed: false })
      .expect(400);
    await expect(
      management.update(auth, entry.id, { status: 'delivered', version: 0, confirmed: true }),
    ).rejects.toThrow();
    const updated = await request(app.getHttpServer())
      .patch(url)
      .auth(bearer, { type: 'bearer' })
      .send({ status: 'received', version: 0, confirmed: true })
      .expect(200);
    expect(updated.body.notification).toBe('queued');
    await request(app.getHttpServer())
      .patch(url)
      .auth(bearer, { type: 'bearer' })
      .send({ status: 'received', version: 0, confirmed: true })
      .expect(409);
    await mail.processPending();
    expect(received.at(-1)).toContain(entry.id);
    const result = await management.update(auth, entry.id, {
      status: 'delivered',
      version: 1,
      confirmed: true,
    });
    expect(result.notification).toBe('queued');
    await mail.processPending();
    const history = await customers.preparedRequests(await customers.authenticate(account.token));
    expect(history.items[0].processingStatus).toBe('delivered');
    const unverified = await create();
    const other = await db.customerPreparedRequest.create({
      data: {
        accountId: unverified.user.id,
        requestKey: randomUUID(),
        payloadHash: 'b'.repeat(64),
        productName: 'Autre article synthétique',
        productSlug: 'autre-recette-email',
        quantity: 1,
        priceXof: 1000,
      },
    });
    expect(
      (await management.update(auth, other.id, { status: 'received', version: 0, confirmed: true }))
        .notification,
    ).toBe('unverified');
    expect(
      await db.mailOutbox.count({
        where: { accountId: unverified.user.id, kind: 'request_status' },
      }),
    ).toBe(0);
  });
  it('valide les variantes, le flocage, le suivi, le push et les avis d’une vraie demande locale', async () => {
    const server = request(app.getHttpServer());
    const product = await db.product.create({
      data: {
        slug: 'maillot-recette-' + randomUUID(),
        name: 'Maillot de recette',
        description: 'Article synthétique',
        category: 'maillots',
        status: 'published',
        availability: 'available',
        stockQuantity: 5,
        priceXof: 12000,
        playerPriceXof: 16000,
        flockingPriceXof: 2000,
        kidsEnabled: true,
        sizes: ['M'],
        colors: ['Vert'],
        previewColor: 'Bleu marine',
      },
    });
    products.push(product.id);
    const photos = ['front', 'back'].map((view, position) => ({
      productId: product.id,
      view,
      position,
      publicId: `recette/${product.id}/${view}`,
      resourceType: 'image',
      state: 'ready' as const,
      secureUrl: `https://res.cloudinary.com/test/image/upload/${view}.webp`,
      expiresAt: new Date(),
    }));
    await db.productMedia.createMany({ data: photos });
    const account = await create();
    await mail.processPending();
    await customers.verifyEmail(token());
    const other = await create();
    const admin = await db.adminAccount.create({
      data: {
        username: 'recette-' + randomUUID(),
        role: 'admin',
        displayName: 'Admin de recette',
        passwordHash: await hashPassword(password),
      },
    });
    admins.push(admin.id);
    const login = await server
      .post('/api/v1/admin/auth/login')
      .send({ username: admin.username, password })
      .expect(200);
    const adminToken = login.body.token as string;
    const push = '/api/v1/admin/order-notifications';
    const endpoint = 'https://fcm.googleapis.com/fcm/send/' + randomUUID();
    const key = Buffer.concat([Buffer.from([4]), randomBytes(64)]).toString('base64url');
    const subscription = { endpoint, auth: randomBytes(16).toString('base64url'), p256dh: key };
    await server
      .post(push + '/subscribe')
      .send(subscription)
      .expect(401);
    await server
      .post(push + '/subscribe')
      .auth(adminToken, { type: 'bearer' })
      .send({ ...subscription, endpoint: 'https://example.test/push' })
      .expect(400);
    await server
      .post(push + '/subscribe')
      .auth(adminToken, { type: 'bearer' })
      .send(subscription)
      .expect(204);
    const payload = {
      productId: product.id,
      requestKey: randomUUID(),
      quantity: 2,
      edition: 'player',
      age: 12,
      color: 'Vert',
      fulfillment: 'delivery',
      withFlocking: true,
      flocking: {
        name: 'Équipe Recette',
        number: '08',
        inkColor: 'or',
        namePosition: { x: 54, y: 32 },
        numberPosition: { x: 48, y: 62 },
      },
    };
    const checkout = (body: object, bearer = account.token) =>
      server.post('/api/v1/customer/requests/checkout').auth(bearer, { type: 'bearer' }).send(body);
    await checkout(payload).expect(400);
    const profile = await server
      .patch('/api/v1/customer/profile')
      .auth(account.token, { type: 'bearer' })
      .send({
        displayName: 'Client de recette',
        phone: '77 000 00 00',
        region: 'Dakar',
        locality: 'Quartier de recette',
      })
      .expect(200);
    expect(profile.body.user.phone).toBe('+221770000000');
    await checkout({ ...payload, age: 13 }).expect(400);
    await checkout({ ...payload, size: 'M' }).expect(400);
    await checkout({ ...payload, quantity: 6 }).expect(400);
    await checkout({ ...payload, priceXof: 1 }).expect(400);
    await checkout({
      ...payload,
      flocking: { ...payload.flocking, namePosition: { x: 100, y: 34 } },
    }).expect(400);
    await checkout({ ...payload, flocking: { ...payload.flocking, inkColor: '#fff' } }).expect(400);
    const accepted = await checkout(payload).expect(201);
    const entryId = accepted.body.id as string;
    expect(accepted.body.unitPriceXof).toBe(18000);
    expect((await checkout(payload).expect(201)).body.id).toBe(entryId);
    await checkout({ ...payload, quantity: 1 }).expect(409);
    await checkout({ ...payload, flocking: { ...payload.flocking, inkColor: 'rouge' } }).expect(
      409,
    );
    const commercialAlert = await db.mailOutbox.findUniqueOrThrow({
      where: { dedupeKey: `commercial_order:${entryId}` },
    });
    expect(commercialAlert.status).toBe('queued');
    expect(
      await db.mailOutbox.count({
        where: { accountId: account.user.id, kind: 'commercial_order' },
      }),
    ).toBe(1);
    expect(commercialAlert.payload).not.toContain('commercial@example.test');
    rejected = true;
    try {
      await mail.processPending();
    } finally {
      rejected = false;
    }
    await db.mailOutbox.update({
      where: { id: commercialAlert.id },
      data: { availableAt: new Date(0) },
    });
    await mail.processPending();
    const alerts = received.filter(
      (message) => message.includes('To: commercial@example.test') && message.includes(entryId),
    );
    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toContain('support@gaindesportif.com');
    expect(alerts[0]).toContain(`/administration/demandes?reference=${entryId}`);
    expect(alerts[0]).toContain('Quantit=C3=A9 : 2');
    expect(alerts[0]).toMatch(/36(?: |=[0-9A-F]{2})+000 F CFA/);
    expect(alerts[0]).not.toContain(account.user.email);
    expect(alerts[0]).not.toContain('770000000');
    expect(alerts[0]).not.toContain('Quartier de recette');
    expect(await db.mailOutbox.findUnique({ where: { id: commercialAlert.id } })).toMatchObject({
      status: 'sent',
      payload: null,
      attempts: 2,
    });
    const orderPush = app.get(OrderPushService);
    expect(await db.orderPushDelivery.count({ where: { requestId: entryId } })).toBe(1);
    await orderPush.dispatch();
    expect(await db.orderPushDelivery.count({ where: { requestId: entryId } })).toBe(0);
    expect(sendNotification).toHaveBeenLastCalledWith(
      expect.objectContaining({ endpoint }),
      JSON.stringify({ title: 'Nouvelle demande boutique', path: '/administration/demandes' }),
      expect.any(Object),
    );
    const adminOrders = await server
      .get('/api/v1/admin/customer-requests')
      .auth(adminToken, { type: 'bearer' })
      .expect(200);
    expect(
      adminOrders.body.items.find((item: { id: string }) => item.id === entryId).orderDetails,
    ).toMatchObject({
      image: photos[0].secureUrl,
      backImage: photos[1].secureUrl,
      age: 12,
      edition: 'player',
      fulfillment: 'delivery',
      flocking: payload.flocking,
      flockingPreviewColor: 'Bleu marine',
      contact: { phone: '+221770000000', region: 'Dakar', locality: 'Quartier de recette' },
    });
    const byReference = (reference: string) =>
      server.get('/api/v1/admin/customer-requests').query({ reference });
    await byReference(entryId).expect(401);
    const targetOrder = await byReference(entryId).auth(adminToken, { type: 'bearer' }).expect(200);
    expect(targetOrder.body.items.map((item: { id: string }) => item.id)).toEqual([entryId]);
    const unknownOrder = await byReference(randomUUID())
      .auth(adminToken, { type: 'bearer' })
      .expect(200);
    expect(unknownOrder.body.items).toEqual([]);
    await byReference('invalid').auth(adminToken, { type: 'bearer' }).expect(400);
    const ownReview = () => server.get(`/api/v1/customer/reviews/${product.id}`);
    await ownReview().expect(401);
    await ownReview()
      .auth(account.token, { type: 'bearer' })
      .expect(200, { eligible: false, review: null });
    const review = (rating: number, bearer = account.token, comment = 'Avis de recette') =>
      server
        .post('/api/v1/customer/reviews')
        .auth(bearer, { type: 'bearer' })
        .send({ productId: product.id, rating, comment });
    await review(5).expect(403);
    const change = (status: string, version: number) =>
      server
        .patch(`/api/v1/admin/customer-requests/${entryId}/status`)
        .auth(adminToken, { type: 'bearer' })
        .send({ status, version, confirmed: true });
    await change('delivered', 0).expect(400);
    expect((await change('received', 0).expect(200)).body.notification).toBe('queued');
    await mail.processPending();
    expect(
      received.some(
        (message) =>
          message.includes(entryId) &&
          message.includes('To: ' + account.user.email) &&
          message.includes('support@gaindesportif.com'),
      ),
    ).toBe(true);
    await change('preparing', 0).expect(409);
    await change('preparing', 1).expect(200);
    await change('ready', 2).expect(400);
    await change('shipped', 2).expect(200);
    await change('delivered', 3).expect(200);
    const deliveredOrders = await management.list();
    expect(deliveredOrders.items.find((item) => item.id === entryId)).toMatchObject({
      processingStatus: 'delivered',
      notificationStatus: 'sent',
    });
    expect(
      await db.mailOutbox.count({ where: { accountId: account.user.id, kind: 'request_status' } }),
    ).toBe(1);
    await review(0).expect(400);
    await review(5, other.token).expect(403);
    await ownReview()
      .auth(account.token, { type: 'bearer' })
      .expect(200, { eligible: true, review: null });
    const beforeReview = await server.get(`/api/v1/products/${product.slug}`).expect(200);
    expect(beforeReview.body.reviewSummary).toEqual({ total: 0, average: null });
    await review(5).expect(201);
    await review(4, account.token, 'Avis modifié').expect(201);
    await ownReview()
      .auth(account.token, { type: 'bearer' })
      .expect(200, { eligible: true, review: { rating: 4, comment: 'Avis modifié' } });
    await ownReview()
      .auth(other.token, { type: 'bearer' })
      .expect(200, { eligible: false, review: null });
    const reviews = await server.get(`/api/v1/products/${product.slug}/reviews`).expect(200);
    expect(reviews.body).toMatchObject({
      total: 1,
      average: 4,
      items: [{ rating: 4, comment: 'Avis modifié', authorName: profile.body.user.displayName }],
    });
    expect(Object.keys(reviews.body.items[0]).sort()).toEqual([
      'authorName',
      'comment',
      'createdAt',
      'rating',
    ]);
    const updatedProduct = await server.get(`/api/v1/products/${product.slug}`).expect(200);
    expect(updatedProduct.body.reviewSummary).toEqual({ total: 1, average: 4 });
    const catalogue = await server.get('/api/v1/products').query({ q: product.name }).expect(200);
    expect(catalogue.body.items).toEqual([
      expect.objectContaining({ id: product.id, reviewSummary: { total: 1, average: 4 } }),
    ]);
    await server
      .delete('/api/v1/customer/requests')
      .auth(account.token, { type: 'bearer' })
      .expect(204);
    const active = await server
      .get('/api/v1/customer/requests')
      .auth(account.token, { type: 'bearer' })
      .expect(200);
    expect(active.body.items[0]).toMatchObject({
      id: entryId,
      processingStatus: 'delivered',
      reviewTarget: { productId: product.id, hasReview: true },
    });
    const isolated = await server
      .get('/api/v1/customer/requests')
      .auth(other.token, { type: 'bearer' })
      .expect(200);
    expect(isolated.body.items).toEqual([]);
    await server
      .post(push + '/unsubscribe')
      .auth(adminToken, { type: 'bearer' })
      .send({ endpoint })
      .expect(204);
    const pickup = await checkout({
      productId: product.id,
      requestKey: randomUUID(),
      quantity: 1,
      size: 'M',
      color: 'Vert',
      fulfillment: 'pickup',
      edition: 'fan',
    }).expect(201);
    expect(pickup.body.unitPriceXof).toBe(12000);
    const changePickup = (status: string, version: number) =>
      server
        .patch(`/api/v1/admin/customer-requests/${pickup.body.id}/status`)
        .auth(adminToken, { type: 'bearer' })
        .send({ status, version, confirmed: true });
    await changePickup('received', 0).expect(200);
    await changePickup('preparing', 1).expect(200);
    await changePickup('shipped', 2).expect(400);
    await changePickup('ready', 2).expect(200);
    await changePickup('delivered', 3).expect(200);
    await db.product.update({ where: { id: product.id }, data: { status: 'draft' } });
    await review(3, account.token, 'Avis conservé hors catalogue').expect(201);
    await ownReview()
      .auth(account.token, { type: 'bearer' })
      .expect(200, {
        eligible: true,
        review: { rating: 3, comment: 'Avis conservé hors catalogue' },
      });
    await server.get(`/api/v1/products/${product.slug}/reviews`).expect(404);
  }, 20000);
  it('supprime les jetons et les e-mails en attente avec le compte', async () => {
    const account = await create();
    await customers.forgot(account.user.email);
    await customers.deleteProfile(await customers.authenticate(account.token), password);
    expect(await db.customerEmailToken.count({ where: { accountId: account.user.id } })).toBe(0);
    expect(await db.mailOutbox.count({ where: { accountId: account.user.id } })).toBe(0);
  });
  it('coupe tout envoi même avec un SMTP valide, tout en gardant inscription et suivi utilisables', async () => {
    const config = app.get(ConfigService);
    config.set('MAIL_ENABLED', false);
    try {
      const before = received.length;
      expect(
        (await request(app.getHttpServer()).get('/api/v1/customer/config').expect(200)).body,
      ).toEqual({ emailEnabled: false });
      const account = await create();
      expect(account.verificationQueued).toBe(false);
      const auth = await customers.authenticate(account.token);
      expect(auth.user.emailVerifiedAt).toBeNull();
      await customers.updateProfile(auth, { displayName: 'Client sans e-mail' });
      await request(app.getHttpServer())
        .post('/api/v1/customer/auth/forgot')
        .send({ email: account.user.email })
        .expect(503);
      expect(await db.customerEmailToken.count({ where: { accountId: account.user.id } })).toBe(0);
      expect(await db.mailOutbox.count({ where: { accountId: account.user.id } })).toBe(0);
      await mail.processPending();
      expect(received.length).toBe(before);
      await expect(customers.login(account.user.email, password)).resolves.toHaveProperty('token');
    } finally {
      config.set('MAIL_ENABLED', true);
    }
  });
});
