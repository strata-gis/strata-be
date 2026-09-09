import { lookup } from 'node:dns/promises';
import { BlockList, isIP } from 'node:net';
import { request as httpRequest, type IncomingMessage } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { setTimeout as delay } from 'node:timers/promises';
import { publicHttpMetrics } from './public-http-metrics.js';

const denied = new BlockList();
for (const [address, prefix] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8],
  ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.168.0.0', 16],
  ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 3]] as const) denied.addSubnet(address, prefix, 'ipv4');
const ipv6Global = new BlockList();
ipv6Global.addSubnet('2000::', 3, 'ipv6');
denied.addSubnet('2001::', 23, 'ipv6');
denied.addSubnet('2001:db8::', 32, 'ipv6');
denied.addSubnet('2002::', 16, 'ipv6');
export function isPublicAddress(address: string) {
  const family = isIP(address);
  return family === 4 ? !denied.check(address, 'ipv4')
    : family === 6 && ipv6Global.check(address, 'ipv6') && !denied.check(address, 'ipv6');
}
export function publicUrl(value: string) {
  const url = new URL(value);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password
    || (url.port && !['80', '443'].includes(url.port))) throw new Error('Destination must be a public HTTP(S) URL');
  return url;
}
const hosts = new Map<string, { active: number; waiting: Array<() => void> }>();
async function acquire(host: string) {
  const state = hosts.get(host) ?? { active: 0, waiting: [] };
  hosts.set(host, state);
  if (state.active >= 2) await new Promise<void>((resolve) => state.waiting.push(resolve));
  else state.active++;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const next = state.waiting.shift();
    if (next) next(); else if (--state.active === 0) hosts.delete(host);
  };
}
export interface PublicRequestOptions {
  method?: 'GET' | 'POST' | 'HEAD'; headers?: Record<string, string>; body?: string;
  timeoutMs?: number; signal?: AbortSignal;
}
export async function publicDestination(value: string, signal?: AbortSignal) {
  const url = publicUrl(value);
  const host = url.hostname.replace(/^\[|\]$/gu, '');
  const timeout = AbortSignal.any([AbortSignal.timeout(30_000), ...(signal ? [signal] : [])]);
  timeout.throwIfAborted();
  let aborted: (() => void) | undefined;
  const addresses = await Promise.race([lookup(host, { all: true, verbatim: true }), new Promise<never>((_, reject) => {
    aborted = () => reject(timeout.reason); timeout.addEventListener('abort', aborted, { once: true });
  })]).finally(() => { if (aborted) timeout.removeEventListener('abort', aborted); });
  if (!addresses.length || addresses.some((a) => !isPublicAddress(a.address))) throw new Error('Non-public DNS destination rejected');
  return { url, host, addresses };
}
async function open(url: URL, options: PublicRequestOptions): Promise<IncomingMessage> {
  const { host, addresses } = await publicDestination(url.href, options.signal);
  const address = addresses[0]!;
  const release = await acquire(host);
  const metrics = publicHttpMetrics.getStore();
  const started = performance.now();
  if (metrics) metrics.requests++;
  return new Promise((resolve, reject) => {
    const req = (url.protocol === 'https:' ? httpsRequest : httpRequest)(url, {
      method: options.method ?? 'GET', headers: { 'accept-encoding': 'identity', ...options.headers },
      signal: options.signal, agent: false,
      // Pin the validated address. A second DNS resolution could rebind to a private host.
      lookup: (_hostname, lookupOptions, callback) => lookupOptions.all
        ? callback(null, [address]) : callback(null, address.address, address.family),
    }, (response) => {
      const socket = response.socket;
      response.once('close', () => {
        if (metrics) {
          metrics.receivedSocketBytes += socket?.bytesRead ?? 0;
          metrics.responseMs += Math.round(performance.now() - started);
          if ((response.statusCode ?? 500) >= 400) metrics.failedResponses++;
        }
        clearTimeout(timer); release();
      });
      resolve(response);
    });
    const timer = setTimeout(() => req.destroy(new Error('Public request timeout')), options.timeoutMs ?? 30_000);
    req.once('error', (error) => { clearTimeout(timer); release(); reject(error); });
    req.end(options.body);
  });
}
export async function openPublicStream(value: string, options: PublicRequestOptions = {}): Promise<IncomingMessage> {
  let url = publicUrl(value);
  for (let redirect = 0; redirect <= 5; redirect++) {
    const response = await open(url, options);
    const status = response.statusCode ?? 500;
    if (status < 300 || status >= 400 || !response.headers.location) return response;
    response.destroy();
    if (redirect === 5) throw new Error('Too many redirects');
    const next = publicUrl(new URL(response.headers.location, url).href);
    if (url.protocol === 'https:' && next.protocol !== 'https:') throw new Error('HTTPS downgrade rejected');
    if (next.origin !== url.origin) options = { ...options, headers: undefined };
    if (status === 303) options = { ...options, method: 'GET', body: undefined };
    url = next;
  }
  throw new Error('Unreachable redirect state');
}
export async function publicMetadata(value: string, options: PublicRequestOptions = {}) {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const response = await openPublicStream(value, options);
      const status = response.statusCode ?? 500;
      if ((status === 429 || status >= 500) && attempt < 2) {
        response.destroy(); await delay(300 * 2 ** attempt, undefined, { signal: options.signal }); continue;
      }
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const chunk of response) {
        size += chunk.length;
        if (size > 8 * 1024 * 1024) { response.destroy(); throw new Error('Metadata response exceeds 8 MiB'); }
        chunks.push(Buffer.from(chunk));
      }
      if (response.headers['content-encoding'] && response.headers['content-encoding'] !== 'identity') throw new Error('Unexpected metadata encoding');
      return { status, headers: response.headers, text: Buffer.concat(chunks).toString('utf8') };
    } catch (error) {
      if (attempt === 2 || !/timeout|ECONNRESET|ETIMEDOUT|EAI_AGAIN/iu.test(String(error))) throw error;
      await delay(300 * 2 ** attempt, undefined, { signal: options.signal });
    }
  }
  throw new Error('Metadata attempts exhausted');
}
