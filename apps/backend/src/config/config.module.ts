import { Global, Module } from '@nestjs/common';
import { CONFIG, loadConfig } from './env';

/**
 * Loads and validates configuration exactly once per process. An invalid
 * configuration throws at startup rather than at the first request.
 */
@Global()
@Module({
  providers: [{ provide: CONFIG, useFactory: loadConfig }],
  exports: [CONFIG],
})
export class AppConfigModule {}
