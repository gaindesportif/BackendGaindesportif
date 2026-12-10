import { Controller, Get, ServiceUnavailableException } from '@nestjs/common';
import { DatabaseService } from '../database/database.service';
@Controller('health')
export class HealthController {
  constructor(private readonly db: DatabaseService) {}
  @Get() live() {
    return { status: 'ok', service: 'gainde-backend' };
  }
  @Get('ready') async ready() {
    try {
      await Promise.all([
        this.db.contactRequest.findFirst({ select: { id: true } }),
        this.db.adminAccount.findFirst({ select: { id: true } }),
        this.db.adminSession.findFirst({ select: { id: true } }),
        this.db.product.findFirst({
          select: {
            id: true,
            stockQuantity: true,
            previewColor: true,
            flockingPriceXof: true,
            playerPriceXof: true,
            kidsEnabled: true,
          },
        }),
        this.db.productCategory.findFirst({ select: { slug: true } }),
        this.db.productMedia.findFirst({ select: { id: true, view: true } }),
        this.db.customerAccount.findFirst({
          select: { id: true, emailVerifiedAt: true, phone: true, region: true, locality: true },
        }),
        this.db.customerSession.findFirst({ select: { id: true } }),
        this.db.customerWishlist.findFirst({ select: { productId: true } }),
        this.db.customerProductView.findFirst({ select: { productId: true } }),
        this.db.customerPreparedRequest.findFirst({
          select: { id: true, processingStatus: true, orderDetails: true },
        }),
        this.db.customerEmailToken.findFirst({ select: { id: true } }),
        this.db.mailOutbox.findFirst({ select: { id: true, infraAccountId: true } }),
        this.db.infraAccount.findFirst({ select: { id: true } }),
        this.db.infraWorkspace.findFirst({ select: { id: true } }),
        this.db.infraSession.findFirst({ select: { id: true } }),
        this.db.infraResetToken.findFirst({ select: { id: true } }),
        this.db.article.findFirst({ select: { id: true, featured: true } }),
        this.db.articleImage.findFirst({ select: { id: true } }),
        this.db.mediaPushSubscription.findFirst({ select: { id: true } }),
        this.db.mediaPushDelivery.findFirst({ select: { articleId: true } }),
        this.db.orderPushSubscription.findFirst({ select: { id: true } }),
        this.db.orderPushDelivery.findFirst({ select: { requestId: true } }),
        this.db.productReview.findFirst({ select: { productId: true } }),
      ]);
      return { status: 'ready' };
    } catch {
      throw new ServiceUnavailableException('Service temporairement indisponible.');
    }
  }
}
