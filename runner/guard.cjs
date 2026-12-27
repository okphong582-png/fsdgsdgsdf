'use strict';
// Nạp trước mọi code chạy trong sandbox. File và tiến trình con do `node --permission` khoá;
// Node 24 chưa có quyền riêng cho mạng nên phần này chặn mạng.
const Module = require('node:module');
const off = (what) => function () {
  const e = new Error(`Sandbox: ${what} bị tắt`);
  e.code = 'ERR_SANDBOX';
  throw e;
};
const seal = (obj, names, what) => {
  for (const n of names) {
    if (obj && n in obj) Object.defineProperty(obj, n, { value: off(what), writable: false, configurable: false });
  }
};
const net = require('node:net');
const dgram = require('node:dgram');
const dns = require('node:dns');
seal(net.Socket.prototype, ['connect'], 'mạng');
seal(net.Server.prototype, ['listen', '_listen2'], 'mạng');
seal(net, ['connect', 'createConnection', '_createServerHandle'], 'mạng');
seal(dgram.Socket.prototype, ['bind', 'connect', 'send', 'addMembership'], 'mạng');
const dnsFns = Object.keys(dns).filter((k) => /^(lookup|resolve|reverse)/.test(k));
seal(dns, dnsFns, 'mạng');
seal(dns.promises, dnsFns, 'mạng');
seal(dns.Resolver.prototype, Object.getOwnPropertyNames(dns.Resolver.prototype).filter((k) => /^(resolve|reverse)/.test(k)), 'mạng');
seal(dns.promises.Resolver.prototype, Object.getOwnPropertyNames(dns.promises.Resolver.prototype).filter((k) => /^(resolve|reverse)/.test(k)), 'mạng');
for (const g of ['fetch', 'WebSocket', 'EventSource']) {
  Object.defineProperty(globalThis, g, { value: off('mạng'), writable: false, configurable: false });
}
// Pyodide cần đúng bảng hằng số này lúc khởi động; mọi binding khác đều bị chặn.
const constants = { fs: require('node:fs').constants };
Object.defineProperty(process, 'binding', {
  value: (name) => (name === 'constants' ? constants : off(`process.binding("${name}")`)()), writable: false, configurable: false,
});
seal(process, ['kill', '_kill', '_linkedBinding', 'dlopen', '_debugProcess', '_debugEnd', '_startProfilerIdleNotifier'], 'chức năng hệ thống');

const denied = new Set(['net', 'tls', '_tls_wrap', '_tls_common', 'http', 'https', 'http2', '_http_client', '_http_agent', '_http_server',
  'dgram', 'dns', 'dns/promises', 'inspector', 'inspector/promises', 'child_process', 'worker_threads', 'cluster', 'repl', 'wasi']);
const check = (id) => {
  if (denied.has(String(id).replace(/^node:/, ''))) off(`module "${id}" (mạng / tiến trình)`)();
};
let locked = false;
function lock() {
  if (locked) return;
  locked = true;
  Module.registerHooks({ resolve(spec, ctx, next) { check(spec); return next(spec, ctx); } });
  const load = Module._load;
  Module._load = function (id, ...r) { check(id); return load.call(this, id, ...r); };
  const get = process.getBuiltinModule;
  Object.defineProperty(process, 'getBuiltinModule', { value: (id) => { check(id); return get.call(process, id); }, configurable: false });
}
Module.syncBuiltinESMExports();
if (process.env.SANDBOX_PY === '1') {
  Object.defineProperty(globalThis, Symbol.for('sandbox.lock'), { value: lock, configurable: true });
} else lock();
