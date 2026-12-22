import type { Ui } from './index.js';

export interface EndpointsLike {
  controlUrl: string;
  /** Gateway portal at `/` (same as `portalUrl`). */
  portalUrl: string;
  /** Web workbench URL under `server.workbenchPath` (trailing slash). */
  workbenchUrl: string;
}

/**
 * Print the user-facing v0.7 addresses: gateway portal (navigation at `/`),
 * gateway workbench (`/devdock/` by default) and the local direct control
 * console (`127.0.0.1:<server.port>/`, never exposed by default).
 */
export function printEndpoints(ui: Ui, endpoints: EndpointsLike): void {
  ui.keyValue([
    ['本机控制台直连', endpoints.controlUrl],
    ['门户 / 导航', endpoints.portalUrl],
    ['网关工作台', endpoints.workbenchUrl],
  ]);
}
