import { Body, Controller, Get, HttpCode, Post, Req, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { IsString, Length, MaxLength } from 'class-validator';
import { AdminGuard, type AdminRequest } from '../admin/admin.guard';
import { OrderPushService } from './order-push.service';

class EndpointDto {
  @IsString() @MaxLength(2048) endpoint!: string;
}
class SubscriptionDto extends EndpointDto {
  @IsString() @Length(22) auth!: string;
  @IsString() @Length(87) p256dh!: string;
}

@Controller('admin/order-notifications')
@UseGuards(AdminGuard)
@Throttle({ default: { limit: 30, ttl: 60000 } })
export class AdminOrderPushController {
  constructor(private readonly push: OrderPushService) {}
  @Get('config')
  config(@Req() req: AdminRequest) {
    return this.push.configuration(req.admin);
  }
  @Post('status')
  @HttpCode(200)
  status(@Req() req: AdminRequest, @Body() dto: EndpointDto) {
    return this.push.status(req.admin, dto.endpoint);
  }
  @Post('subscribe')
  @HttpCode(204)
  subscribe(@Req() req: AdminRequest, @Body() dto: SubscriptionDto) {
    return this.push.subscribe(req.admin, dto.endpoint, dto.auth, dto.p256dh);
  }
  @Post('unsubscribe')
  @HttpCode(204)
  unsubscribe(@Req() req: AdminRequest, @Body() dto: EndpointDto) {
    return this.push.unsubscribe(req.admin, dto.endpoint);
  }
}
