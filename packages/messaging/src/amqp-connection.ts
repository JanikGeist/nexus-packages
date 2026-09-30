import {
  Inject,
  Injectable,
  Logger,
  OnApplicationShutdown,
} from "@nestjs/common";
import * as amqp from "amqp-connection-manager";
import type {
  AmqpConnectionManager,
  ChannelWrapper,
} from "amqp-connection-manager";
import type { ConfirmChannel } from "amqplib";
import type { ResolvedMessagingOptions } from "./messaging-options";
import { MESSAGING_OPTIONS } from "./messaging-options";

/** Swappable in tests; defaults to `amqp-connection-manager`'s `connect`. */
export const AMQP_CONNECT = Symbol("AMQP_CONNECT");
export type AmqpConnect = (
  urls: string[],
  options?: amqp.AmqpConnectionManagerOptions,
) => AmqpConnectionManager;

export const defaultConnect: AmqpConnect = (urls, options) =>
  amqp.connect(urls, options);

const HEARTBEAT_SECONDS = 20;

/**
 * One broker connection per service, reconnecting on its own. It connects in
 * the background, so the service boots and serves HTTP while the broker is
 * down; publishes then wait in the outbox and consumers attach on reconnect.
 */
@Injectable()
export class AmqpConnection implements OnApplicationShutdown {
  private readonly logger = new Logger("messaging");
  private readonly connection: AmqpConnectionManager;
  /** Confirm channel for publishing; resolves a publish once the broker has it. */
  readonly publishChannel: ChannelWrapper;
  /** Channel for consumers, with the configured prefetch. */
  readonly consumeChannel: ChannelWrapper;

  constructor(
    @Inject(MESSAGING_OPTIONS) options: ResolvedMessagingOptions,
    @Inject(AMQP_CONNECT) connect: AmqpConnect,
  ) {
    this.connection = connect([options.url], {
      heartbeatIntervalInSeconds: HEARTBEAT_SECONDS,
      connectionOptions: {
        clientProperties: { connection_name: options.source },
      },
    });
    this.connection.on("connect", () =>
      this.logger.log(`connected to the broker as ${options.serviceName}`),
    );
    this.connection.on("disconnect", ({ err }) =>
      this.logger.warn(`broker connection lost: ${err?.message ?? "closed"}`),
    );
    this.connection.on("connectFailed", ({ err }) =>
      this.logger.warn(`broker connection failed: ${err?.message}`),
    );

    this.publishChannel = this.connection.createChannel({
      name: "publish",
      confirm: true,
      json: false,
    });
    this.consumeChannel = this.connection.createChannel({
      name: "consume",
      confirm: false,
      json: false,
      setup: (channel: ConfirmChannel) => channel.prefetch(options.prefetch),
    });
  }

  isConnected(): boolean {
    return this.connection.isConnected();
  }

  async onApplicationShutdown(): Promise<void> {
    await this.consumeChannel.close().catch(() => undefined);
    await this.publishChannel.close().catch(() => undefined);
    await this.connection.close().catch(() => undefined);
  }
}
