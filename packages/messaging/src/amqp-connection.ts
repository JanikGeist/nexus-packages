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
import type { ConfirmChannel, Message, Options } from "amqplib";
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
 * The broker refused this message itself, so publishing it again as it is
 * won't help soon: a mandatory message nothing is bound for (`unroutable`), or
 * a publish the broker nacked. Anything else (timeout, lost connection) is the
 * broker being unavailable.
 */
export class PublishRejectedError extends Error {
  constructor(
    readonly reason: "unroutable" | "nacked",
    message: string,
  ) {
    super(message);
    this.name = "PublishRejectedError";
  }
}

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
  /** Mandatory publishes awaiting their confirm, and whether they came back. */
  private readonly returns = new Map<string, boolean>();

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
      setup: async (channel: ConfirmChannel) => {
        channel.on("return", (msg: Message) => this.onReturn(msg));
      },
    });
    this.consumeChannel = this.connection.createChannel({
      name: "consume",
      confirm: false,
      json: false,
      setup: (channel: ConfirmChannel) => channel.prefetch(options.prefetch),
    });
  }

  /**
   * Publishes on the confirm channel and resolves once the broker has the
   * message. A `mandatory` message that no queue is bound for is returned by
   * the broker before it confirms, and rejects with `PublishRejectedError`.
   */
  async publish(
    exchange: string,
    routingKey: string,
    content: Buffer,
    options: Options.Publish & { messageId: string; timeout?: number },
  ): Promise<void> {
    const { messageId, mandatory = false } = options;
    if (mandatory) this.returns.set(messageId, false);
    try {
      await this.publishChannel.publish(exchange, routingKey, content, options);
    } catch (err) {
      this.returns.delete(messageId);
      if (err instanceof Error && err.message === "message nacked") {
        throw new PublishRejectedError(
          "nacked",
          `the broker nacked ${routingKey} ${messageId}`,
        );
      }
      throw err;
    }
    // RabbitMQ sends basic.return before the confirm, so it is in by now.
    const returned = this.returns.get(messageId) === true;
    this.returns.delete(messageId);
    if (returned) {
      throw new PublishRejectedError(
        "unroutable",
        `no queue is bound for ${exchange} "${routingKey}"`,
      );
    }
  }

  isConnected(): boolean {
    return this.connection.isConnected();
  }

  private onReturn(msg: Message): void {
    const id = msg.properties.messageId as string | undefined;
    if (id === undefined || !this.returns.has(id)) {
      this.logger.warn(
        `the broker returned an untracked message for ${msg.fields.routingKey}`,
      );
      return;
    }
    this.returns.set(id, true);
  }

  async onApplicationShutdown(): Promise<void> {
    await this.consumeChannel.close().catch(() => undefined);
    await this.publishChannel.close().catch(() => undefined);
    await this.connection.close().catch(() => undefined);
  }
}
