import { createServer, type IncomingMessage, type RequestListener, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { FetchHttpClient, NetworkError } from './http-client';

/** Runs against a real local server, so aborts and dropped connections behave as in production. */
describe('FetchHttpClient', () => {
  const client = new FetchHttpClient();
  const signal = new AbortController().signal;
  let server: Server | undefined;

  async function serve(handler: RequestListener): Promise<string> {
    server = createServer(handler);
    await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  }

  async function stop(): Promise<void> {
    const closing = server;
    server = undefined;
    if (!closing) return;
    await new Promise((resolve) => {
      closing.close(resolve);
      closing.closeAllConnections();
    });
  }

  afterEach(stop);

  async function readBody(req: IncomingMessage): Promise<string> {
    let text = '';
    for await (const chunk of req) text += chunk;
    return text;
  }

  it('sends method, headers and a JSON body, and parses a JSON response', async () => {
    const url = await serve(async (req, res) => {
      const seen = {
        method: req.method,
        key: req.headers['x-api-key'],
        type: req.headers['content-type'],
        body: await readBody(req),
      };
      res.setHeader('content-type', 'application/json; charset=utf-8').end(JSON.stringify(seen));
    });

    const res = await client.request({ method: 'POST', url, headers: { 'x-api-key': 'k' }, body: { a: 1 }, signal });

    expect(res).toEqual({
      status: 200,
      body: { method: 'POST', key: 'k', type: 'application/json', body: '{"a":1}' },
    });
  });

  it('keeps a content-type set by the adapter, whatever its casing', async () => {
    const url = await serve((req, res) => void res.end(req.headers['content-type']));
    const headers = { 'Content-Type': 'application/vnd.vendor+json' };
    const res = await client.request({ method: 'POST', url, headers, body: {}, signal });
    expect(res.body).toBe('application/vnd.vendor+json');
  });

  it.each([400, 429, 500])('resolves for HTTP %i', async (status) => {
    const url = await serve((_req, res) => {
      res.writeHead(status, { 'content-type': 'application/json' }).end('{"error":"x"}');
    });
    expect(await client.request({ method: 'GET', url, signal })).toEqual({ status, body: { error: 'x' } });
  });

  it.each([
    { name: 'not JSON', type: 'text/html', body: '<h1>hi</h1>' },
    { name: 'malformed JSON', type: 'application/json', body: '{"a":' },
    { name: 'an empty JSON body', type: 'application/json', body: '' },
  ])('returns the raw text for $name', async ({ type, body }) => {
    const url = await serve((_req, res) => void res.setHeader('content-type', type).end(body));
    expect((await client.request({ method: 'GET', url, signal })).body).toBe(body);
  });

  it('rejects with NetworkError, without the URL, when the connection is refused', async () => {
    const url = await serve(() => {});
    await stop();

    const err = await client.request({ method: 'GET', url: `${url}/search/SECRET`, signal }).catch((e: unknown) => e);

    expect(err).toBeInstanceOf(NetworkError);
    expect(err).toMatchObject({ code: 'ECONNREFUSED', message: 'Network error (ECONNREFUSED)' });
  });

  it('rejects with NetworkError when the connection drops mid-body', async () => {
    const url = await serve((_req, res) => {
      res.writeHead(200, { 'content-length': '100' });
      res.write('partial', () => res.destroy());
    });
    await expect(client.request({ method: 'GET', url, signal })).rejects.toBeInstanceOf(NetworkError);
  });

  it.each([
    { name: 'before the response', handler: (() => {}) as RequestListener },
    {
      name: 'mid-body',
      handler: ((_req, res) => void res.writeHead(200).write('partial')) as RequestListener,
    },
  ])('rejects with the abort reason when aborted $name', async ({ handler }) => {
    const url = await serve(handler);
    const controller = new AbortController();
    const reason = new Error('too slow');
    setTimeout(() => controller.abort(reason), 50);
    await expect(client.request({ method: 'GET', url, signal: controller.signal })).rejects.toBe(reason);
  });

  it.each([
    { name: 'URL', url: 'not a url SECRET', headers: undefined },
    { name: 'header value', url: 'http://127.0.0.1', headers: { token: 'SECRET\nx' } },
  ])('an invalid $name is not a NetworkError and is not echoed in the message', async ({ url, headers }) => {
    const err = await client.request({ method: 'GET', url, headers, signal }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(Error);
    expect(err).not.toBeInstanceOf(NetworkError);
    expect((err as Error).message).not.toContain('SECRET');
  });
});
