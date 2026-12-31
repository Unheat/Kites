/**
 * Server-Sent Events framing shared by the extension's Cloud Shared Pool client and the
 * Worker's upstream stream adapters.
 *
 * The decoder follows the SSE wire rules the providers actually use: `data:` fields may carry
 * or omit the leading space, several `data:` lines before a blank line join into one event,
 * `event:`/`id:`/`retry:` fields and `:` comment keep-alives are not data, and LF, CRLF and CR
 * line endings all work. Network chunks may split a line, a CRLF pair or a multi-byte UTF-8
 * character; the line buffer and streaming `TextDecoder` keep that transparent.
 */

/** One dispatched SSE event. */
export interface SseEvent {
  /** Event type from the last `event:` field, or `message` when absent. */
  event: string;
  /** Joined `data:` lines of the event, separated by `\n`. */
  data: string;
  /** Last `id:` field value, when the stream supplied one. */
  id?: string;
}

/** Thrown when a streamed body exceeds the caller's byte ceiling. */
export class SseBodyTooLargeError extends Error {
  /**
   * @param maxBytes - Byte ceiling that was exceeded.
   */
  constructor(maxBytes: number) {
    super(`SSE body exceeded maximum size of ${maxBytes} bytes`);
    this.name = 'SseBodyTooLargeError';
  }
}

/** Options for {@link readSseEvents}. */
export interface ReadSseOptions {
  /** Maximum encoded bytes accepted before aborting the stream. */
  maxBytes?: number;
  /** Cancellation signal; aborts the underlying reader as well. */
  signal?: AbortSignal;
}

/**
 * Incremental SSE frame decoder.
 *
 * Call {@link feed} for each decoded network chunk, then {@link end} once at EOF to flush the
 * decoder, a trailing unterminated line and any pending event (EOF without a blank line is
 * accepted).
 */
export class SseEventDecoder {
  private readonly decoder = new TextDecoder();
  private buffer = '';
  private dataLines: string[] = [];
  private eventName = '';
  private eventId: string | undefined;
  private firstLine = true;

  /**
   * Consumes one encoded network chunk and returns any events it completed.
   *
   * @param chunk - Raw bytes from the stream.
   * @returns Events dispatched by this chunk.
   */
  feed(chunk: Uint8Array): SseEvent[] {
    const events: SseEvent[] = [];
    this.buffer += this.decoder.decode(chunk, { stream: true });
    this.drainLines(false, events);
    return events;
  }

  /**
   * Flushes the decoder, a trailing unterminated line and any pending event at stream end.
   *
   * @returns Events completed by the end of the stream.
   */
  end(): SseEvent[] {
    const events: SseEvent[] = [];
    this.buffer += this.decoder.decode();
    this.drainLines(true, events);
    if (this.buffer.length > 0) {
      this.handleLine(this.buffer, events);
      this.buffer = '';
    }
    this.dispatch(events);
    return events;
  }

  /**
   * Splits complete lines out of the buffer and feeds them to the field parser.
   *
   * @param atEof - Whether the stream has ended, so a trailing CR is a real line break.
   * @param events - Event sink for the current call.
   */
  private drainLines(atEof: boolean, events: SseEvent[]): void {
    let lineBreak = this.nextLineBreak(this.buffer, atEof);
    while (lineBreak !== null) {
      const line = this.buffer.slice(0, lineBreak.index);
      this.buffer = this.buffer.slice(lineBreak.index + lineBreak.length);
      this.handleLine(line, events);
      lineBreak = this.nextLineBreak(this.buffer, atEof);
    }
  }

  /**
   * Finds the next LF, CRLF or CR line ending, waiting on a trailing CR that may be half of a
   * CRLF pair split across chunks.
   *
   * @param input - Buffered decoded text.
   * @param atEof - Whether no more bytes will arrive.
   * @returns Line break index and length, or null when no complete line ending is available.
   */
  private nextLineBreak(input: string, atEof: boolean): { index: number; length: number } | null {
    const lf = input.indexOf('\n');
    const cr = input.indexOf('\r');
    let index: number;
    if (lf === -1 && cr === -1) return null;
    if (lf === -1) index = cr;
    else if (cr === -1) index = lf;
    else index = Math.min(lf, cr);
    if (input[index] === '\r') {
      if (index === input.length - 1 && !atEof) return null;
      return { index, length: input[index + 1] === '\n' ? 2 : 1 };
    }
    return { index, length: 1 };
  }

  /**
   * Parses one SSE line into the pending event state.
   *
   * @param rawLine - Line without its terminator.
   * @param events - Event sink for a blank-line dispatch.
   */
  private handleLine(rawLine: string, events: SseEvent[]): void {
    let line = rawLine;
    if (this.firstLine) {
      this.firstLine = false;
      if (line.charCodeAt(0) === 0xfeff) line = line.slice(1);
    }
    if (line === '') {
      this.dispatch(events);
      return;
    }
    if (line.startsWith(':')) return;
    const colon = line.indexOf(':');
    const field = colon === -1 ? line : line.slice(0, colon);
    let value = colon === -1 ? '' : line.slice(colon + 1);
    if (value.startsWith(' ')) value = value.slice(1);
    if (field === 'data') {
      this.dataLines.push(value);
    } else if (field === 'event') {
      this.eventName = value;
    } else if (field === 'id') {
      if (!value.includes('\0')) this.eventId = value;
    }
  }

  /**
   * Emits the pending event when it has data, then resets the per-event fields.
   *
   * @param events - Event sink.
   */
  private dispatch(events: SseEvent[]): void {
    if (this.dataLines.length === 0) {
      this.eventName = '';
      return;
    }
    const data = this.dataLines.join('\n');
    const name = this.eventName || 'message';
    this.dataLines = [];
    this.eventName = '';
    events.push(this.eventId === undefined ? { event: name, data } : { event: name, data, id: this.eventId });
  }
}

/**
 * Reads an SSE byte stream as events, cancelling the reader when the consumer stops early or
 * the cancellation signal fires.
 *
 * @param stream - Raw SSE response body bytes.
 * @param options - Optional byte ceiling and cancellation signal.
 * @returns Async generator of SSE events.
 * @throws SseBodyTooLargeError when the encoded body exceeds `maxBytes`.
 */
export async function* readSseEvents(
  stream: ReadableStream<Uint8Array>,
  options: ReadSseOptions = {}
): AsyncGenerator<SseEvent> {
  const reader = stream.getReader();
  const decoder = new SseEventDecoder();
  let bytes = 0;
  let aborted = false;

  const abortError = (): DOMException => new DOMException('The operation was aborted.', 'AbortError');
  const onAbort = (): void => {
    aborted = true;
    void reader.cancel(abortError()).catch(() => {});
  };

  if (options.signal) {
    if (options.signal.aborted) {
      aborted = true;
    } else {
      options.signal.addEventListener('abort', onAbort, { once: true });
    }
  }

  try {
    if (aborted) throw abortError();
    while (true) {
      const { done, value } = await reader.read();
      if (aborted) throw abortError();
      if (done) break;
      if (value && value.byteLength > 0) {
        bytes += value.byteLength;
        if (options.maxBytes !== undefined && bytes > options.maxBytes) {
          throw new SseBodyTooLargeError(options.maxBytes);
        }
        for (const event of decoder.feed(value)) {
          yield event;
          if (aborted) throw abortError();
        }
      }
    }
    for (const event of decoder.end()) {
      yield event;
    }
  } finally {
    if (options.signal) options.signal.removeEventListener('abort', onAbort);
    try {
      await reader.cancel();
    } catch {
      // The stream is already closed or errored; releasing the lock is all that remains.
    }
    reader.releaseLock();
  }
}
