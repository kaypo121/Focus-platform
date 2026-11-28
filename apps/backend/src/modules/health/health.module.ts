import { Module } from '@nestjs/common';
import { ClassificationModule } from '../classification/classification.module';
import { HealthController } from './health.controller';

@Module({
  imports: [ClassificationModule],
  controllers: [HealthController],
})
export class HealthModule {}
