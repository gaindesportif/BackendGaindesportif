import { Module } from '@nestjs/common';
import { MailModule } from '../mail/mail.module';
import { AdminModule } from '../admin/admin.module';
import { CustomerManagementController } from './customer-management.controller';
import { CustomerManagementService } from './customer-management.service';
import { CustomerController } from './customer.controller';
import { AdminOrderPushController } from './order-push.controller';
import { OrderPushService } from './order-push.service';
import { CustomerGuard } from './customer.guard';
import { CustomerService } from './customer.service';

@Module({
  imports: [MailModule, AdminModule],
  controllers: [CustomerController, CustomerManagementController, AdminOrderPushController],
  providers: [CustomerService, CustomerGuard, CustomerManagementService, OrderPushService],
})
export class CustomerModule {}
