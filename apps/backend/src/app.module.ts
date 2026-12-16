import { MiddlewareConsumer, Module, type NestModule } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { AppConfigModule } from './config/config.module';
import { DbModule } from './db/db.module';
import { CommonModule } from './common/common.module';
import { JwtAuthGuard } from './common/jwt-auth.guard';
import { RequestIdMiddleware } from './common/request-id.middleware';
import { AuthModule } from './modules/auth/auth.module';
import { DevicesModule } from './modules/devices/devices.module';
import { GoalsModule } from './modules/goals/goals.module';
import { RestrictionsModule } from './modules/restrictions/restrictions.module';
import { SessionsModule } from './modules/sessions/sessions.module';
import { SummariesModule } from './modules/summaries/summaries.module';
import { StudyModule } from './modules/study/study.module';
import { ClassificationModule } from './modules/classification/classification.module';
import { EventsModule } from './modules/events/events.module';
import { AnalyticsModule } from './modules/analytics/analytics.module';
import { AccountModule } from './modules/account/account.module';
import { FlagsModule } from './modules/flags/flags.module';
import { HealthModule } from './modules/health/health.module';

@Module({
  imports: [
    AppConfigModule,
    DbModule,
    CommonModule,
    AuthModule,
    DevicesModule,
    GoalsModule,
    RestrictionsModule,
    SummariesModule,
    SessionsModule,
    StudyModule,
    FlagsModule,
    ClassificationModule,
    EventsModule,
    AnalyticsModule,
    AccountModule,
    HealthModule,
  ],
  providers: [{ provide: APP_GUARD, useClass: JwtAuthGuard }],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(RequestIdMiddleware).forRoutes('{*path}');
  }
}
