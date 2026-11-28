import { Module } from '@nestjs/common';
import { RestrictionsController } from './restrictions.controller';
import { RestrictionsRepository } from './restrictions.repository';
import { RestrictionsService } from './restrictions.service';

@Module({
  controllers: [RestrictionsController],
  providers: [RestrictionsService, RestrictionsRepository],
  exports: [RestrictionsService, RestrictionsRepository],
})
export class RestrictionsModule {}
