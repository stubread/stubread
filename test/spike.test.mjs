import { test } from 'node:test';
import assert from 'node:assert/strict';
import { keccakText } from '../lib/hex.mjs';
import { SLOTS, cloneTarget, scanPowers } from '../lib/facts.mjs';
import { bucketShare, bucketSupply, fingerprint } from '../lib/fingerprint.mjs';
import { parseQuestion } from '../lib/intent.mjs';

const minus1 = (h) => '0x' + (BigInt(h) - 1n).toString(16).padStart(64, '0');

test('EIP-1967 slots are keccak(label) - 1', () => {
  assert.equal(SLOTS.impl, minus1(keccakText('eip1967.proxy.implementation')));
  assert.equal(SLOTS.admin, minus1(keccakText('eip1967.proxy.admin')));
  assert.equal(SLOTS.beacon, minus1(keccakText('eip1967.proxy.beacon')));
});

test('share buckets absorb noise, not real moves', () => {
  assert.equal(bucketShare(31.2), bucketShare(31.4));
  assert.notEqual(bucketShare(31.2), bucketShare(36));
  assert.equal(bucketSupply('1000000000000000000000000000'), bucketSupply('1000400000000000000000000000'));
  assert.notEqual(bucketSupply('1000000000000000000000000000'), bucketSupply('1010000000000000000000000000'));
});

test('owner transfer and proxy upgrade change the fingerprint', () => {
  const base = { codehash: '0x1', impl_codehash: '0x2', owner: '0xaaaa', owner_call: 'ok', proxy: { type: 'transparent', implementation: '0xi1', admin: '0xad' }, powers: {}, token: { total_supply: '1000' } };
  const fp = fingerprint('contract_risk', base);
  assert.notEqual(fp, fingerprint('contract_risk', { ...base, owner: '0xbbbb' }));
  assert.notEqual(fp, fingerprint('contract_risk', { ...base, proxy: { ...base.proxy, implementation: '0xi2' }, impl_codehash: '0x3' }));
  assert.notEqual(fingerprint('renounce_status', base), fingerprint('renounce_status', { ...base, owner: '0x0000000000000000000000000000000000000000' }));
});

test('clone detection (both variants seen on 4663)', () => {
  assert.ok(cloneTarget('0x3d3d3d3d363d3d37363d733be8b97fd0e713b5abe0649fa830223b6b4bc5995af43d3d93803e602a57fd5bf3'));
  assert.ok(cloneTarget('0x363d3d373d3d3d363d73bebebebebebebebebebebebebebebebebebebebe5af43d82803e903d91602b57fd5bf3'));
  assert.equal(cloneTarget('0x6080'), null);
});

test('power scan finds PUSH4 selectors', () => {
  // PUSH4 40c10f19 (mint(address,uint256))
  assert.deepEqual(Object.keys(scanPowers('0x6340c10f1914')), ['mint']);
});

test('intent parsing: mixed language and typos', () => {
  const a = '0x0bd7d308f8e1639fab988df18a8011f41eacad73';
  assert.equal(parseQuestion(`owner ${a} udah renon belum`).intent, 'renounce_status');
  assert.equal(parseQuestion(`siapa dev yg deploy ${a}`).intent, 'deployer');
  assert.equal(parseQuestion(`top holdr ${a}?`).intent, 'holder_concentration');
  assert.equal(parseQuestion(`bisa mint ga ${a}`).intent, 'contract_risk');
  assert.equal(parseQuestion('no address here').error, 'no_address');
});
