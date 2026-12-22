import { afterEach, describe, expect, it } from 'vitest';
import { DockerError } from '@devdock/core/errors';
import {
  createTestApp,
  createFakeDocker,
  errorOf,
  json,
  makeDockerStatus,
  type TestApp,
} from './helpers.js';

let current: TestApp | undefined;

afterEach(async () => {
  if (current !== undefined) {
    const app = current;
    current = undefined;
    await app.close();
  }
});

async function setup(options: Parameters<typeof createTestApp>[0] = {}): Promise<TestApp> {
  current = await createTestApp(options);
  return current;
}

function postJson(
  t: TestApp,
  url: string,
  body: unknown,
): Promise<{ statusCode: number; body: string; headers: Record<string, unknown> }> {
  return t.app.inject({
    method: 'POST',
    url,
    headers: { 'content-type': 'application/json' },
    payload: JSON.stringify(body),
  });
}

describe('docker status / logs / operations', () => {
  it('GET /docker/status returns the DockerStatus shape (200 even when Docker is unavailable)', async () => {
    const t = await setup();
    const response = await t.app.inject({ method: 'GET', url: '/api/v1/docker/status' });
    expect(response.statusCode).toBe(200);
    const body = json(response);
    expect(body.projectName).toBe('devdock');
    expect(body.dockerJobs).toBe(true);
    expect((body.gitea as { service: string }).service).toBe('gitea');
    expect((body.environment as { dockerInstalled: boolean }).dockerInstalled).toBe(true);
    expect(t.docker.calls).toContain('status');

    // Unavailable Docker is not an error: environment flags report it and
    // containers are 'missing'.
    const fake = createFakeDocker();
    fake.statusResult = makeDockerStatus({
      environment: {
        dockerInstalled: false,
        daemonRunning: false,
        composeAvailable: false,
        permissionDenied: false,
        dockerVersion: null,
        composeVersion: null,
        message: '请安装 Docker Desktop/Engine',
      },
      gitea: {
        service: 'gitea',
        state: 'missing',
        health: 'none',
        statusText: 'missing',
        image: null,
        containerId: null,
        startedAt: null,
        exitCode: null,
      },
      runner: {
        service: 'runner',
        state: 'missing',
        health: 'none',
        statusText: 'missing',
        image: null,
        containerId: null,
        startedAt: null,
        exitCode: null,
      },
      endpoints: {
        controlUrl: 'http://127.0.0.1:3001',
        gatewayUrl: 'http://127.0.0.1:8080',
        giteaUrl: null,
        giteaSsh: null,
        proxyMode: 'direct',
      },
    });
    const t2 = await createTestApp({ docker: fake });
    current = t2;
    const unavailable = await t2.app.inject({ method: 'GET', url: '/api/v1/docker/status' });
    expect(unavailable.statusCode).toBe(200);
    const parsed = json(unavailable) as {
      environment: { dockerInstalled: boolean; message: string };
      gitea: { state: string };
    };
    expect(parsed.environment.dockerInstalled).toBe(false);
    expect(parsed.environment.message).toContain('Docker');
    expect(parsed.gitea.state).toBe('missing');
  });

  it('POST /docker/up accepts {} or no body and returns the operation response', async () => {
    const t = await setup();
    t.docker.notes = ['Gitea 已就绪', 'runner 已注册'];
    const withBody = await postJson(t, '/api/v1/docker/up', {});
    expect(withBody.statusCode).toBe(200);
    const operation = json(withBody) as {
      ok: boolean;
      action: string;
      message: string;
      status: { projectName: string };
    };
    expect(operation.ok).toBe(true);
    expect(operation.action).toBe('up');
    expect(operation.status.projectName).toBe('devdock');
    expect(operation.message).toContain('Gitea 已就绪');
    expect(operation.message).toContain('runner 已注册');
    expect(t.docker.calls.filter((call) => call === 'up')).toHaveLength(1);

    const noBody = await t.app.inject({ method: 'POST', url: '/api/v1/docker/up' });
    expect(noBody.statusCode).toBe(200);
    expect((json(noBody) as { action: string }).action).toBe('up');
    expect(t.docker.calls.filter((call) => call === 'up')).toHaveLength(2);

    // With no notes the message falls back to a default.
    const t2 = await createTestApp();
    current = t2;
    const bare = await t2.app.inject({ method: 'POST', url: '/api/v1/docker/up' });
    expect((json(bare) as { message: string }).message).toBe('Docker 服务已启动');
  });

  it('POST /docker/down defaults to keeping volumes and forwards removeVolumes', async () => {
    const t = await setup();
    const keep = await t.app.inject({ method: 'POST', url: '/api/v1/docker/down' });
    expect(keep.statusCode).toBe(200);
    const keepBody = json(keep) as {
      ok: boolean;
      action: string;
      message: string;
      status: unknown;
    };
    expect(keepBody.ok).toBe(true);
    expect(keepBody.action).toBe('down');
    expect(keepBody.message).toContain('保留数据卷');
    expect(t.docker.calls).toContain('down:false');

    const remove = await postJson(t, '/api/v1/docker/down', { removeVolumes: true });
    expect(remove.statusCode).toBe(200);
    expect((json(remove) as { message: string }).message).toContain('移除数据卷');
    expect(t.docker.calls).toContain('down:true');

    const invalid = await postJson(t, '/api/v1/docker/down', { removeVolumes: 'yes' });
    expect(invalid.statusCode).toBe(400);
    expect(errorOf(invalid).code).toBe('VALIDATION_ERROR');
  });

  it('POST /docker/restart forwards the optional service list', async () => {
    const t = await setup();
    const all = await t.app.inject({ method: 'POST', url: '/api/v1/docker/restart' });
    expect(all.statusCode).toBe(200);
    expect((json(all) as { action: string; message: string }).action).toBe('restart');
    expect((json(all) as { message: string }).message).toContain('全部服务');
    expect(t.docker.calls).toContain('restart:');

    const gitea = await postJson(t, '/api/v1/docker/restart', { services: ['gitea'] });
    expect(gitea.statusCode).toBe(200);
    expect((json(gitea) as { message: string }).message).toContain('gitea');
    expect(t.docker.calls).toContain('restart:gitea');

    const runner = await postJson(t, '/api/v1/docker/restart', { services: ['runner'] });
    expect(runner.statusCode).toBe(200);
    expect(t.docker.calls).toContain('restart:runner');

    for (const body of [
      { services: [] },
      { services: ['redis'] },
      { services: 'gitea' },
      { unexpected: true },
    ]) {
      const invalid = await postJson(t, '/api/v1/docker/restart', body);
      expect(invalid.statusCode, JSON.stringify(body)).toBe(400);
      expect(errorOf(invalid).code).toBe('VALIDATION_ERROR');
    }
    expect(t.docker.calls.filter((call) => call.startsWith('restart:'))).toHaveLength(3);
  });

  it('GET /docker/logs validates service/tail and returns DockerLogsResponse', async () => {
    const t = await setup();
    const logs = await t.app.inject({
      method: 'GET',
      url: '/api/v1/docker/logs?service=gitea&tail=50',
    });
    expect(logs.statusCode).toBe(200);
    expect(json(logs)).toEqual({
      service: 'gitea',
      logs: 'gitea log line 1\ngitea log line 2',
      tail: 50,
    });
    expect(t.docker.calls).toContain('logs:gitea:50');

    const defaults = await t.app.inject({
      method: 'GET',
      url: '/api/v1/docker/logs?service=runner',
    });
    expect(defaults.statusCode).toBe(200);
    expect((json(defaults) as { tail: number; service: string }).tail).toBe(100);
    expect((json(defaults) as { service: string }).service).toBe('runner');
    expect(t.docker.calls).toContain('logs:runner:100');

    for (const url of [
      '/api/v1/docker/logs',
      '/api/v1/docker/logs?service=redis',
      '/api/v1/docker/logs?service=gitea&tail=0',
      '/api/v1/docker/logs?service=gitea&tail=2001',
      '/api/v1/docker/logs?service=gitea&unknown=1',
    ]) {
      const invalid = await t.app.inject({ method: 'GET', url });
      expect(invalid.statusCode, url).toBe(400);
      expect(errorOf(invalid).code, url).toBe('VALIDATION_ERROR');
    }
  });
});

describe('DockerError mapping', () => {
  it('maps DockerError(503, hint) to a structured 503 with details.hint and logs the stack', async () => {
    const t = await setup();
    t.docker.upError = new DockerError('Docker daemon 不可用', {
      status: 503,
      code: 'DOCKER_DAEMON_UNAVAILABLE',
      hint: '请启动 Docker daemon（例如 sudo systemctl start docker）后重试',
    });
    const response = await postJson(t, '/api/v1/docker/up', {});
    expect(response.statusCode).toBe(503);
    expect(response.headers['content-type']).toContain('application/json');
    const error = errorOf(response);
    expect(error.code).toBe('DOCKER_DAEMON_UNAVAILABLE');
    expect(error.message).toBe('Docker daemon 不可用');
    expect(error.details).toEqual({
      hint: '请启动 Docker daemon（例如 sudo systemctl start docker）后重试',
    });
    expect(error.requestId).toEqual(expect.any(String));
    // No stack trace leaks into the body.
    expect(response.body).not.toContain('at ');
    expect(response.body).not.toContain('stack');

    const line = t.logs.lines().find((entry) => entry.requestId === error.requestId);
    expect(line?.level).toBe(50);
    expect(line?.status).toBe(503);
    expect(line?.code).toBe('DOCKER_DAEMON_UNAVAILABLE');
    expect((line?.err as { stack?: string } | undefined)?.stack).toContain('Docker daemon 不可用');
  });

  it('keeps DockerError status/code for 4xx and logs it as warn without a stack', async () => {
    const t = await setup();
    t.docker.upError = new DockerError('Gitea 部署未启用', {
      status: 400,
      code: 'GITEA_DEPLOY_DISABLED',
      hint: '请先在配置中设置 gitea.deploy=true',
    });
    const response = await postJson(t, '/api/v1/docker/up', {});
    expect(response.statusCode).toBe(400);
    const error = errorOf(response);
    expect(error.code).toBe('GITEA_DEPLOY_DISABLED');
    expect(error.details).toEqual({ hint: '请先在配置中设置 gitea.deploy=true' });

    const line = t.logs.lines().find((entry) => entry.requestId === error.requestId);
    expect(line?.level).toBe(40);
    expect(line?.status).toBe(400);
    expect(line?.err).toBeUndefined();
    expect(JSON.stringify(line)).not.toContain('stack');
  });

  it('maps unknown Docker layer errors to a generic 500 without leaking internals', async () => {
    const t = await setup();
    t.docker.upError = new Error('spawn docker ENOENT at /usr/bin/docker');
    const response = await postJson(t, '/api/v1/docker/up', {});
    expect(response.statusCode).toBe(500);
    const error = errorOf(response);
    expect(error.code).toBe('INTERNAL_ERROR');
    expect(error.message).toBe('服务器内部错误');
    expect(response.body).not.toContain('ENOENT');
    expect(response.body).not.toContain('/usr/bin/docker');

    const line = t.logs.lines().find((entry) => entry.requestId === error.requestId);
    expect(line?.level).toBe(50);
    expect((line?.err as { stack?: string } | undefined)?.stack).toContain('spawn docker ENOENT');
  });

  it('rejects unknown keys in docker up/down/restart bodies with 400', async () => {
    const t = await setup();
    for (const [url, body] of [
      ['/api/v1/docker/up', { force: true }],
      ['/api/v1/docker/down', { removeVolumes: false, force: true }],
      ['/api/v1/docker/restart', { services: ['gitea'], force: true }],
    ] as const) {
      const response = await postJson(t, url, body);
      expect(response.statusCode, url).toBe(400);
      expect(errorOf(response).code, url).toBe('VALIDATION_ERROR');
    }
    expect(t.docker.calls).toEqual([]);
  });
});
