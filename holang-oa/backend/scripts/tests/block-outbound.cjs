'use strict';

// Preload only in the isolated regression child. Incoming HTTP and Prisma's
// loopback engine connection remain available; external HTTP cannot escape.
const fs = require('node:fs');
const http = require('node:http');
const https = require('node:https');

function blocked(kind) {
  fs.appendFileSync(process.env.OA_TEST_NETWORK_LOG, `${kind}\n`);
  throw new Error(`Regression blocked an unexpected outbound ${kind} request`);
}

globalThis.fetch = async () => blocked('fetch');

for (const transport of [http, https]) {
  for (const method of ['request', 'get']) {
    const original = transport[method];
    transport[method] = function (target, ...args) {
      let hostname;
      if (typeof target === 'string' || target instanceof URL) {
        hostname = new URL(target).hostname;
      } else {
        hostname = target?.hostname || target?.host || 'localhost';
      }
      if (!['localhost', '127.0.0.1', '::1', '[::1]'].includes(hostname)) {
        return blocked('http');
      }
      return original.call(this, target, ...args);
    };
  }
}
