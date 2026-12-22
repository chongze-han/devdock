import type { Ui } from './index.js';

export interface EndpointsLike {
  controlUrl: string;
  gatewayUrl: string;
}

/** Print the two user-facing addresses: control console/API and gateway. */
export function printEndpoints(ui: Ui, endpoints: EndpointsLike): void {
  ui.keyValue([
    ['控制台 / Web', endpoints.controlUrl],
    ['网关', endpoints.gatewayUrl],
  ]);
}
