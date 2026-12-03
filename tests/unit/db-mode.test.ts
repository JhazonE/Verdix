import assert from 'node:assert/strict';
import { resolveDbMode } from '../../lib/db-mode';

// ── this machine ──
for (const host of [undefined, '', '  ', 'localhost', 'LOCALHOST', '127.0.0.1', '::1', '[::1]', '0.0.0.0']) {
    assert.equal(resolveDbMode(host), 'local', `this machine: ${JSON.stringify(host)}`);
}

// ── a server on the store's own network is still local ──
for (const host of [
    '192.168.1.10',
    '10.0.0.5',
    '172.16.4.2',
    '169.254.10.1',
    'SERVER-PC',
    'mysql',
    'server.local',
    'db.lan',
    'host.docker.internal',
    'fe80::1',
    'fd12:3456::1',
]) {
    assert.equal(resolveDbMode(host), 'local', `store network: ${host}`);
}

// ── anything reached over the internet or a hosting provider is cloud ──
for (const host of [
    'mysql-fal.railway.internal',
    'shinkansen.proxy.rlwy.net',
    'db.example.com',
    '203.0.113.20',
    '172.32.0.1',
    '2001:db8::1',
]) {
    assert.equal(resolveDbMode(host), 'cloud', `cloud: ${host}`);
}

console.log('✓ db-mode tests passed');
