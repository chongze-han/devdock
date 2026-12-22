import { lookup as dnsLookup } from 'node:dns/promises';
import ipaddr from 'ipaddr.js';
import { AppError } from '../errors/index.js';

/** Human-readable description of the always-allowed upstream ranges. */
export const DEFAULT_ALLOWED_HOSTS_DESCRIPTION: readonly string[] = [
  'localhost',
  '*.localhost',
  '127.0.0.0/8',
  '10.0.0.0/8',
  '172.16.0.0/12',
  '192.168.0.0/16',
  '::1/128',
  'fc00::/7',
];

export interface UpstreamPolicyOptions {
  /** Extra allowed upstreams: exact hostnames, `*.suffix`, IPs or CIDRs. */
  allowedHosts?: string[];
  /** Injectable DNS resolver (defaults to `dns.lookup(..., { all: true })`). */
  lookup?: (hostname: string) => Promise<Array<{ address: string; family: number }>>;
}

type ParsedIp = ReturnType<typeof ipaddr.parse>;

type AllowRule =
  | { kind: 'exact'; host: string }
  | { kind: 'wildcard'; suffix: string }
  | { kind: 'ip'; address: ParsedIp }
  | { kind: 'cidr'; network: ParsedIp; prefix: number };

interface ResolvedAddress {
  address: string;
  family: number;
}

const REJECTABLE_STATUSES = new Set([400, 403]);

function reject(status: 400 | 403, message: string, details: Record<string, unknown>): never {
  throw new AppError(status, 'UPSTREAM_NOT_ALLOWED', message, { details });
}

function normalizeHostname(raw: string): string {
  return raw.trim().toLowerCase().replace(/\.+$/, '');
}

function stripBrackets(raw: string): string {
  return raw.startsWith('[') && raw.endsWith(']') ? raw.slice(1, -1) : raw;
}

/** Parse an IP literal (optionally bracketed) and normalize IPv4-mapped IPv6. */
function parseIp(raw: string): ParsedIp | null {
  const candidate = stripBrackets(raw.trim());
  if (candidate.length === 0 || !ipaddr.isValid(candidate)) {
    return null;
  }
  try {
    const parsed = ipaddr.parse(candidate);
    if (parsed instanceof ipaddr.IPv6 && parsed.isIPv4MappedAddress()) {
      return parsed.toIPv4Address();
    }
    return parsed;
  } catch {
    return null;
  }
}

function parseCidr(raw: string): { network: ParsedIp; prefix: number } | null {
  if (!ipaddr.isValidCIDR(raw)) {
    return null;
  }
  try {
    const [network, prefix] = ipaddr.parseCIDR(raw);
    if (network instanceof ipaddr.IPv6 && network.isIPv4MappedAddress() && prefix >= 96) {
      return { network: network.toIPv4Address(), prefix: prefix - 96 };
    }
    return { network, prefix };
  } catch {
    return null;
  }
}

function parseAllowRule(entry: string): AllowRule | null {
  const raw = entry.trim().toLowerCase();
  if (raw.length === 0) {
    return null;
  }
  if (raw.includes('/')) {
    const cidr = parseCidr(raw);
    return cidr === null ? null : { kind: 'cidr', ...cidr };
  }
  if (raw.startsWith('*.')) {
    const suffix = normalizeHostname(raw.slice(2));
    if (
      suffix.length === 0 ||
      suffix.startsWith('.') ||
      suffix.includes('*') ||
      /\s/.test(suffix)
    ) {
      return null;
    }
    return { kind: 'wildcard', suffix };
  }
  const ip = parseIp(raw);
  if (ip !== null) {
    return { kind: 'ip', address: ip };
  }
  const host = normalizeHostname(raw);
  if (host.length === 0 || host.includes('*') || /\s/.test(host)) {
    return null;
  }
  return { kind: 'exact', host };
}

function hostMatchesRule(host: string, address: ParsedIp | null, rule: AllowRule): boolean {
  if (address !== null) {
    if (rule.kind === 'ip') {
      if (address.kind() !== rule.address.kind()) {
        return false;
      }
      const bits = address.kind() === 'ipv4' ? 32 : 128;
      return address.match([rule.address, bits]);
    }
    if (rule.kind === 'cidr') {
      if (address.kind() !== rule.network.kind()) {
        return false;
      }
      return address.match([rule.network, rule.prefix]);
    }
    return false;
  }
  if (rule.kind === 'exact') {
    return host === rule.host;
  }
  if (rule.kind === 'wildcard') {
    return host.length > rule.suffix.length + 1 && host.endsWith(`.${rule.suffix}`);
  }
  return false;
}

function isExplicitlyAllowed(
  host: string,
  address: ParsedIp | null,
  allowedHosts: readonly string[],
): boolean {
  for (const entry of allowedHosts) {
    const rule = parseAllowRule(entry);
    if (rule !== null && hostMatchesRule(host, address, rule)) {
      return true;
    }
  }
  return false;
}

function isLocalhostName(host: string): boolean {
  return host === 'localhost' || host.endsWith('.localhost');
}

/** Whether an already-normalized IP is in the default private/loopback ranges. */
function isDefaultAllowedAddress(address: ParsedIp): boolean {
  const range = address.range();
  return range === 'loopback' || range === 'private' || range === 'uniqueLocal';
}

async function defaultLookup(hostname: string): Promise<ResolvedAddress[]> {
  const rows = await dnsLookup(hostname, { all: true, verbatim: true });
  return rows.map((row) => ({ address: row.address, family: row.family }));
}

function lookupFailureMessage(error: unknown): string {
  if (error instanceof Error && error.message.length > 0) {
    return error.message;
  }
  return 'DNS 解析失败';
}

/**
 * Validate that an upstream URL is safe to connect to.
 *
 * Default policy: loopback, private (RFC1918) and IPv6 unique-local addresses,
 * plus `localhost` / `*.localhost` are allowed. Explicit allowlist entries
 * (exact hostname, `*.suffix`, IP or CIDR) additionally permit matching hosts
 * and are trusted without re-checking DNS results. Public hostnames are only
 * allowed when every resolved address falls in an allowed range.
 *
 * Rejections are `AppError` with code `UPSTREAM_NOT_ALLOWED` (400 for
 * malformed/non-http URLs or credentials, 403 for policy denials) and a
 * `details.reason` field. Secrets are never included.
 */
export async function assertUpstreamAllowed(
  upstream: string | URL,
  options: UpstreamPolicyOptions = {},
): Promise<void> {
  let url: URL;
  if (upstream instanceof URL) {
    url = upstream;
  } else {
    try {
      url = new URL(upstream.trim());
    } catch {
      reject(400, '上游地址格式无效', { reason: 'invalid-url' });
    }
  }

  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    reject(400, '上游地址仅支持 http/https 协议', {
      reason: 'unsupported-protocol',
      protocol: url.protocol,
    });
  }
  if (url.username.length > 0 || url.password.length > 0) {
    reject(400, '上游地址不能包含账号或密码', { reason: 'credentials-not-allowed' });
  }

  const host = normalizeHostname(stripBrackets(url.hostname));
  if (host.length === 0) {
    reject(400, '上游地址缺少主机名', { reason: 'invalid-url' });
  }
  const address = parseIp(host);
  const allowedHosts = options.allowedHosts ?? [];

  if (isExplicitlyAllowed(host, address, allowedHosts)) {
    return;
  }

  if (address !== null) {
    if (isDefaultAllowedAddress(address)) {
      return;
    }
    reject(403, `上游主机 ${host} 不在允许的私网/回环范围内`, {
      reason: 'address-not-allowed',
      hostname: host,
      address: address.toNormalizedString(),
      range: address.range(),
    });
  }

  if (isLocalhostName(host)) {
    return;
  }

  let resolved: ResolvedAddress[];
  try {
    const lookup = options.lookup ?? defaultLookup;
    resolved = await lookup(host);
  } catch (error) {
    reject(403, `无法解析上游主机 ${host}，已拒绝连接`, {
      reason: 'dns-resolution-failed',
      hostname: host,
      error: lookupFailureMessage(error),
    });
  }

  if (!Array.isArray(resolved) || resolved.length === 0) {
    reject(403, `无法解析上游主机 ${host}，已拒绝连接`, {
      reason: 'dns-resolution-failed',
      hostname: host,
    });
  }

  const addresses: string[] = [];
  for (const row of resolved) {
    addresses.push(row.address);
    const parsed = parseIp(row.address);
    if (parsed === null || !isDefaultAllowedAddress(parsed)) {
      reject(403, `上游主机 ${host} 解析到了不允许的地址`, {
        reason: 'resolved-address-not-allowed',
        hostname: host,
        addresses,
      });
    }
  }
}

/** Non-throwing variant of {@link assertUpstreamAllowed}. */
export async function isUpstreamAllowed(
  upstream: string | URL,
  options: UpstreamPolicyOptions = {},
): Promise<boolean> {
  try {
    await assertUpstreamAllowed(upstream, options);
    return true;
  } catch (error) {
    if (error instanceof AppError && REJECTABLE_STATUSES.has(error.status)) {
      return false;
    }
    return false;
  }
}
