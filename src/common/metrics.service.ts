import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { RealtimeService } from '../realtime/realtime.service';

/**
 * Publishes ConcurrentSockets per task to CloudWatch when METRICS_CLOUDWATCH=true
 * (the ECS autoscaling signal); otherwise logs it. The AWS SDK client is loaded
 * lazily so local development needs neither the package nor credentials.
 */
@Injectable()
export class MetricsService implements OnModuleInit {
  private readonly logger = new Logger(MetricsService.name);
  private readonly enabled: boolean;
  private readonly namespace: string;

  constructor(
    private readonly realtime: RealtimeService,
    config: ConfigService,
  ) {
    this.enabled = config.get<string>('METRICS_CLOUDWATCH') === 'true';
    this.namespace = config.get<string>('METRICS_NAMESPACE', 'Lamma/Backend');
  }

  onModuleInit() {
    setInterval(() => void this.publish(), 30_000).unref();
  }

  private async publish() {
    const value = this.realtime.lastSocketCount;
    if (!this.enabled) {
      this.logger.debug(`ConcurrentSockets=${value}`);
      return;
    }
    try {
      const mod =
        (await import('@aws-sdk/client-cloudwatch')) as typeof import('@aws-sdk/client-cloudwatch');
      const client = new mod.CloudWatchClient({});
      await client.send(
        new mod.PutMetricDataCommand({
          Namespace: this.namespace,
          MetricData: [
            {
              MetricName: 'ConcurrentSockets',
              Value: value,
              Unit: 'Count',
              Dimensions: [
                { Name: 'Task', Value: process.env.HOSTNAME ?? 'local' },
              ],
            },
          ],
        }),
      );
    } catch (err) {
      this.logger.warn(`metric publish failed: ${(err as Error).message}`);
    }
  }
}
