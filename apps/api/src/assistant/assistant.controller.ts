import { Body, Controller, Get, Inject, Logger, Param, Post, Req, Res } from '@nestjs/common';
import {
  assistantQuestionSchema,
  type AssistantChatView,
  type AssistantQuestionInput,
  type AssistantStatus,
} from '@business-software/shared';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { SESSION_SERVICE, type SessionService } from '../auth/session.service.js';
import { describeError } from '../errors.js';
import { CurrentCaller, Permission } from '../http/permission.decorator.js';
import type { Caller } from '../http/session.js';
import { UuidPipe } from '../http/uuid.pipe.js';
import { ZodBodyPipe } from '../http/zod-body.pipe.js';
import { ChatService } from './chat.service.js';

const ALIVE_MS = 15_000;

/** The assistant (P3.3; Module 09). Staff need the switch for it, off by default (`09` #10). */
@Permission('assistant.use')
@Controller('assistant')
export class AssistantController {
  private readonly logger = new Logger('Assistant');

  constructor(
    @Inject(ChatService) private readonly chats: ChatService,
    @Inject(SESSION_SERVICE) private readonly sessions: SessionService,
  ) {}

  @Get()
  status(@CurrentCaller() caller: Caller): Promise<AssistantStatus> {
    return this.chats.status(caller);
  }

  @Get('chats/:id')
  chat(
    @CurrentCaller() caller: Caller,
    @Param('id', UuidPipe) id: string,
  ): Promise<AssistantChatView> {
    return this.chats.chat(caller, id);
  }

  /**
   * The answer as it is written: one JSON event a line. A refusal comes before the stream, as a
   * normal error. A stream that ends without `done` broke; the page asks again with its key.
   */
  @Post('questions')
  async ask(
    @CurrentCaller() caller: Caller,
    @Body(new ZodBodyPipe(assistantQuestionSchema)) body: AssistantQuestionInput,
    @Req() request: IncomingMessage,
    @Res() response: ServerResponse,
  ): Promise<void> {
    const send = await this.chats.ask(caller, body, this.sessions.contextOf(request).ip);
    response.writeHead(200, {
      'Content-Type': 'application/x-ndjson; charset=utf-8',
      // no-transform: a proxy that compresses would hold the words back.
      'Cache-Control': 'no-store, no-transform',
    });
    // Claude can think for a while without a word. An empty line says the connection is alive; the
    // page takes a minute of silence for a lost one.
    const alive = setInterval(() => {
      if (response.writable) response.write('\n');
    }, ALIVE_MS);
    try {
      await send((event) => {
        // The browser may have gone; the answer is finished and saved all the same.
        if (response.writable) response.write(`${JSON.stringify(event)}\n`);
      });
    } catch (error) {
      this.logger.error(`An answer broke: ${describeError(error)}`);
    } finally {
      clearInterval(alive);
    }
    response.end();
  }
}
