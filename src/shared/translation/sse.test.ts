import { describe, expect, it, vi } from 'vitest';
import {
  readSseEvents,
  SseBodyTooLargeError,
  SseEventDecoder,
  type SseEvent,
} from './sse';

function streamOf(chunks: Array<string | Uint8Array>): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(typeof chunk === 'string' ? encoder.encode(chunk) : chunk);
      }
      controller.close();
    },
  });
}

async function collect(stream: ReadableStream<Uint8Array>, options?: { maxBytes?: number; signal?: AbortSignal }): Promise<SseEvent[]> {
  const events: SseEvent[] = [];
  for await (const event of readSseEvents(stream, options)) {
    events.push(event);
  }
  return events;
}

describe('SseEventDecoder', () => {
  it('accepts data: with or without a space, LF/CRLF/CR endings and blank-line dispatch', async () => {
    const body = [
      'data: one',
      '',
      'data:two',
      '',
      'data: three',
      '\r\n\r\n',
      'data: four\r\r',
    ].join('\n');
    const events = await collect(streamOf([body]));
    expect(events).toEqual([
      { event: 'message', data: 'one' },
      { event: 'message', data: 'two' },
      { event: 'message', data: 'three' },
      { event: 'message', data: 'four' },
    ]);
  });

  it('ignores comments/keep-alives and exposes event:/id: without treating them as data', async () => {
    const body = [
      ': keep-alive',
      'event: error',
      'id: 42',
      'retry: 1000',
      'unknown: field',
      'data: {"ok":false}',
      '',
      ': another ping',
      '',
    ].join('\n');
    const events = await collect(streamOf([body]));
    expect(events).toEqual([{ event: 'error', data: '{"ok":false}', id: '42' }]);
  });

  it('joins multi-line data events with a newline before parsing', async () => {
    const body = 'event: message\ndata: {"a":\ndata: 1}\n\ndata: [DONE]\n\n';
    const events = await collect(streamOf([body]));
    expect(events).toEqual([
      { event: 'message', data: '{"a":\n1}' },
      { event: 'message', data: '[DONE]' },
    ]);
  });

  it('buffers events split mid-line, mid-field and mid-UTF-8 across chunks', async () => {
    const encoder = new TextEncoder();
    const payload = `data: ${JSON.stringify({ text: '你好' })}\r\n\r\n`;
    const bytes = encoder.encode(payload);
    const splitAtChar = encoder.encode(payload.slice(0, payload.indexOf('你'))).length + 1;
    const chunks = [
      bytes.slice(0, 3),
      bytes.slice(3, splitAtChar),
      bytes.slice(splitAtChar, bytes.length - 2),
      bytes.slice(bytes.length - 2),
    ];
    const events = await collect(streamOf(chunks));
    expect(events).toHaveLength(1);
    expect(JSON.parse(events[0].data)).toEqual({ text: '你好' });
  });

  it('handles a CRLF pair split across chunks and a trailing CR at EOF', async () => {
    const decoder = new SseEventDecoder();
    const events = [
      ...decoder.feed(new TextEncoder().encode('data: a\r')),
      ...decoder.feed(new TextEncoder().encode('\n\r\n')),
      ...decoder.feed(new TextEncoder().encode('data: b\r')),
      ...decoder.end(),
    ];
    expect(events).toEqual([
      { event: 'message', data: 'a' },
      { event: 'message', data: 'b' },
    ]);
  });

  it('dispatches an unterminated final event at EOF and drops empty data events', async () => {
    const decoder = new SseEventDecoder();
    const events = [
      ...decoder.feed(new TextEncoder().encode(': ping\n\n')),
      ...decoder.feed(new TextEncoder().encode('data: last')),
      ...decoder.end(),
    ];
    expect(events).toEqual([{ event: 'message', data: 'last' }]);
  });

  it('strips a leading BOM', async () => {
    const events = await collect(streamOf(['\uFEFFdata: bom\n\n']));
    expect(events).toEqual([{ event: 'message', data: 'bom' }]);
  });
});

describe('readSseEvents', () => {
  it('enforces maxBytes and cancels the reader', async () => {
    const cancel = vi.fn();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('data: 0123456789\n\n'));
      },
      cancel,
    });
    await expect(collect(stream, { maxBytes: 8 })).rejects.toBeInstanceOf(SseBodyTooLargeError);
    expect(cancel).toHaveBeenCalled();
  });

  it('cancels the reader when the consumer breaks early', async () => {
    const cancel = vi.fn();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('data: one\n\ndata: two\n\n'));
        controller.enqueue(new TextEncoder().encode('data: three\n\n'));
      },
      cancel,
    });
    const seen: string[] = [];
    for await (const event of readSseEvents(stream)) {
      seen.push(event.data);
      if (event.data === 'one') break;
    }
    expect(seen).toEqual(['one']);
    expect(cancel).toHaveBeenCalled();
  });

  it('rejects with AbortError when the cancellation signal fires mid-stream', async () => {
    const controller = new AbortController();
    const stream = new ReadableStream<Uint8Array>({
      start(streamController) {
        streamController.enqueue(new TextEncoder().encode('data: one\n\n'));
      },
    });
    const seen: string[] = [];
    await expect(
      (async () => {
        for await (const event of readSseEvents(stream, { signal: controller.signal })) {
          seen.push(event.data);
          controller.abort();
        }
      })()
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(seen).toEqual(['one']);
  });
});
