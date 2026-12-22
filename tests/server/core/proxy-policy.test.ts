import { describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_ALLOWED_HOSTS_DESCRIPTION,
  assertUpstreamAllowed,
  isUpstreamAllowed,
  type UpstreamPolicyOptions,
} from '@server/core/proxy/index.js';
import { AppError } from '@server/core/errors/index.js';

interface LookupRow {
  address: string;
  family: number;
}

async function expectNotAllowed(
  upstream: string | URL,
  options: UpstreamPolicyOptions | undefined,
  expectedStatus: 400 | 403,
  expectedReason: string,
): Promise<AppError> {
  try {
    await assertUpstreamAllowed(upstream, options);
  } catch (error) {
    expect(error).toBeInstanceOf(AppError);
    const appError = error as AppError;
    expect(appError.status).toBe(expectedStatus);
    expect(appError.code).toBe('UPSTREAM_NOT_ALLOWED');
    expect(appError.expose).toBe(true);
    expect(appError.details).toMatchObject({ reason: expectedReason });
    return appError;
  }
  throw new Error(`expected ${String(upstream)} to be rejected`);
}

describe('DEFAULT_ALLOWED_HOSTS_DESCRIPTION', () => {
  it('describes localhost and the private/loopback/unique-local ranges', () => {
    expect(Array.isArray(DEFAULT_ALLOWED_HOSTS_DESCRIPTION)).toBe(true);
    expect(DEFAULT_ALLOWED_HOSTS_DESCRIPTION).toEqual(
      expect.arrayContaining([
        'localhost',
        '*.localhost',
        '127.0.0.0/8',
        '10.0.0.0/8',
        '172.16.0.0/12',
        '192.168.0.0/16',
        '::1/128',
        'fc00::/7',
      ]),
    );
  });
});

describe('assertUpstreamAllowed default ranges', () => {
  it('allows localhost, *.localhost and loopback/private/unique-local literals', async () => {
    const allowed = [
      'http://localhost:3000',
      'http://LOCALHOST:3000/some/path',
      'http://localhost./',
      'https://api.localhost/',
      'http://deep.api.localhost:8080/thing',
      'http://127.0.0.1:3000/',
      'http://127.10.20.30/',
      'http://10.0.0.1:8080/',
      'http://172.16.0.1/',
      'http://172.31.255.254/',
      'http://192.168.0.1/',
      'http://192.168.255.254:9000/',
      'http://[::1]:8080/',
      'http://[fd12:3456::1]/',
      'http://[fc00::1]/',
      'http://[::ffff:127.0.0.1]/',
      'http://[::ffff:10.1.2.3]:3000/',
    ];
    for (const upstream of allowed) {
      await expect(assertUpstreamAllowed(upstream), upstream).resolves.toBeUndefined();
      await expect(isUpstreamAllowed(upstream), upstream).resolves.toBe(true);
    }
    // URL instances are accepted too.
    await expect(assertUpstreamAllowed(new URL('http://127.0.0.1:3000/'))).resolves.toBeUndefined();
  });

  it('rejects public, link-local, unspecified, CGNAT and multicast addresses by default', async () => {
    const rejected = [
      'http://8.8.8.8:53/',
      'http://1.1.1.1/',
      'http://93.184.216.34/',
      'http://169.254.169.254/latest/meta-data/',
      'http://0.0.0.0:3000/',
      'http://100.64.0.1/',
      'http://172.32.0.1/',
      'http://192.169.0.1/',
      'http://224.0.0.1/',
      'http://[fe80::1]/',
      'http://[2001:db8::1]/',
      'http://[::ffff:169.254.169.254]/',
      'http://[::ffff:8.8.8.8]/',
      'http://[::]/',
      'http://[ff02::1]/',
    ];
    for (const upstream of rejected) {
      const error = await expectNotAllowed(upstream, undefined, 403, 'address-not-allowed');
      expect(error.message.length).toBeGreaterThan(0);
      await expect(isUpstreamAllowed(upstream), upstream).resolves.toBe(false);
    }
  });

  it('rejects malformed URLs, non-http protocols and URLs with credentials', async () => {
    await expectNotAllowed('not a url', undefined, 400, 'invalid-url');
    await expectNotAllowed('', undefined, 400, 'invalid-url');
    await expectNotAllowed('ftp://127.0.0.1/file', undefined, 400, 'unsupported-protocol');
    await expectNotAllowed('file:///etc/passwd', undefined, 400, 'unsupported-protocol');
    const error = await expectNotAllowed(
      'http://admin:s3cr3t-pass@127.0.0.1:3000/',
      undefined,
      400,
      'credentials-not-allowed',
    );
    expect(JSON.stringify(error.details)).not.toContain('s3cr3t-pass');
    await expect(isUpstreamAllowed('ftp://127.0.0.1/')).resolves.toBe(false);
  });
});

describe('assertUpstreamAllowed DNS resolution', () => {
  it('allows a hostname when every resolved address is loopback/private/unique-local', async () => {
    const lookup = vi.fn((): Promise<LookupRow[]> =>
      Promise.resolve([
        { address: '10.0.0.7', family: 4 },
        { address: '192.168.1.20', family: 4 },
        { address: 'fd00::7', family: 6 },
      ]),
    );
    await expect(
      assertUpstreamAllowed('http://internal.example.test:9000/path', { lookup }),
    ).resolves.toBeUndefined();
    expect(lookup).toHaveBeenCalledTimes(1);
    expect(lookup).toHaveBeenCalledWith('internal.example.test');

    await expect(isUpstreamAllowed('https://internal.example.test/', { lookup })).resolves.toBe(
      true,
    );
    expect(lookup).toHaveBeenCalledTimes(2);
  });

  it('rejects hostnames resolving to public addresses, even when mixed with private ones', async () => {
    const publicLookup = vi.fn((): Promise<LookupRow[]> =>
      Promise.resolve([{ address: '93.184.216.34', family: 4 }]),
    );
    const error = await expectNotAllowed(
      'http://example.com/',
      { lookup: publicLookup },
      403,
      'resolved-address-not-allowed',
    );
    expect(error.details).toMatchObject({ hostname: 'example.com' });

    const mixedLookup = vi.fn((): Promise<LookupRow[]> =>
      Promise.resolve([
        { address: '10.0.0.7', family: 4 },
        { address: '93.184.216.34', family: 4 },
      ]),
    );
    await expectNotAllowed(
      'http://mixed.example.test/',
      { lookup: mixedLookup },
      403,
      'resolved-address-not-allowed',
    );

    const metadataLookup = vi.fn((): Promise<LookupRow[]> =>
      Promise.resolve([{ address: '169.254.169.254', family: 4 }]),
    );
    await expectNotAllowed(
      'http://metadata.example.test/',
      { lookup: metadataLookup },
      403,
      'resolved-address-not-allowed',
    );
  });

  it('rejects hosts when DNS fails, returns no addresses, or returns invalid addresses', async () => {
    const failingLookup = vi.fn((): Promise<LookupRow[]> =>
      Promise.reject(new Error('getaddrinfo ENOTFOUND nope.invalid')),
    );
    const failed = await expectNotAllowed(
      'http://nope.invalid/',
      { lookup: failingLookup },
      403,
      'dns-resolution-failed',
    );
    expect(failed.details).toMatchObject({ hostname: 'nope.invalid' });

    const emptyLookup = vi.fn((): Promise<LookupRow[]> => Promise.resolve([]));
    await expectNotAllowed(
      'http://empty.invalid/',
      { lookup: emptyLookup },
      403,
      'dns-resolution-failed',
    );

    const invalidLookup = vi.fn((): Promise<LookupRow[]> =>
      Promise.resolve([{ address: 'not-an-ip', family: 4 }]),
    );
    await expectNotAllowed(
      'http://weird.invalid/',
      { lookup: invalidLookup },
      403,
      'resolved-address-not-allowed',
    );
  });
});

describe('assertUpstreamAllowed allowlist semantics', () => {
  it('allows exact hostnames without consulting DNS (port is ignored)', async () => {
    const lookup = vi.fn((): Promise<LookupRow[]> =>
      Promise.reject(new Error('lookup should not be called for allowlisted hostnames')),
    );
    const options: UpstreamPolicyOptions = { allowedHosts: ['Example.COM'], lookup };
    await expect(
      assertUpstreamAllowed('http://example.com:8443/any/path', options),
    ).resolves.toBeUndefined();
    expect(lookup).not.toHaveBeenCalled();
    // Port is not part of the allowlist match.
    await expect(
      assertUpstreamAllowed('http://example.com:9999/', options),
    ).resolves.toBeUndefined();
  });

  it('matches *.suffix only for subdomains, never the apex or lookalike hosts', async () => {
    const lookup = vi.fn((): Promise<LookupRow[]> =>
      Promise.resolve([{ address: '93.184.216.34', family: 4 }]),
    );
    const options: UpstreamPolicyOptions = { allowedHosts: ['*.example.com'], lookup };
    await expect(
      assertUpstreamAllowed('http://api.example.com/', options),
    ).resolves.toBeUndefined();
    await expect(
      assertUpstreamAllowed('http://deep.api.example.com:8080/', options),
    ).resolves.toBeUndefined();
    expect(lookup).not.toHaveBeenCalled();

    await expectNotAllowed('http://example.com/', options, 403, 'resolved-address-not-allowed');
    await expectNotAllowed(
      'http://evil-example.com/',
      options,
      403,
      'resolved-address-not-allowed',
    );
    await expectNotAllowed(
      'http://api.example.com.evil.test/',
      options,
      403,
      'resolved-address-not-allowed',
    );
  });

  it('allows exact IPs, IPv4-mapped forms and CIDR ranges from the allowlist', async () => {
    const lookup = vi.fn((): Promise<LookupRow[]> =>
      Promise.reject(new Error('lookup should not be called for allowlisted literals')),
    );
    const options: UpstreamPolicyOptions = {
      allowedHosts: ['8.8.8.8', '2001:4860:4860::8888', '93.184.216.0/24', '2001:db8:abcd::/48'],
      lookup,
    };
    await expect(assertUpstreamAllowed('http://8.8.8.8:53/', options)).resolves.toBeUndefined();
    await expect(
      assertUpstreamAllowed('http://[::ffff:8.8.8.8]/', options),
    ).resolves.toBeUndefined();
    await expect(
      assertUpstreamAllowed('http://[2001:4860:4860::8888]/', options),
    ).resolves.toBeUndefined();
    await expect(assertUpstreamAllowed('http://93.184.216.34/', options)).resolves.toBeUndefined();
    await expect(
      assertUpstreamAllowed('http://[2001:db8:abcd:1::5]/', options),
    ).resolves.toBeUndefined();
    expect(lookup).not.toHaveBeenCalled();

    await expectNotAllowed('http://8.8.4.4/', options, 403, 'address-not-allowed');
    await expectNotAllowed('http://93.184.217.1/', options, 403, 'address-not-allowed');
    await expectNotAllowed('http://[2001:db8:abce::1]/', options, 403, 'address-not-allowed');
  });

  it('ignores invalid allowlist entries and still applies default rules', async () => {
    const options: UpstreamPolicyOptions = {
      allowedHosts: ['', '  ', 'not a host', '*.', '999.1.1.1/33', '*', 'bad/entry'],
    };
    await expect(assertUpstreamAllowed('http://127.0.0.1/', options)).resolves.toBeUndefined();
    await expect(assertUpstreamAllowed('http://localhost/', options)).resolves.toBeUndefined();
    await expectNotAllowed('http://8.8.8.8/', options, 403, 'address-not-allowed');
  });

  it('does not bypass protocol or credential checks via the allowlist', async () => {
    const options: UpstreamPolicyOptions = { allowedHosts: ['example.com', '127.0.0.1'] };
    await expectNotAllowed('ftp://example.com/', options, 400, 'unsupported-protocol');
    await expectNotAllowed(
      'http://user:pass@example.com/',
      options,
      400,
      'credentials-not-allowed',
    );
  });
});
