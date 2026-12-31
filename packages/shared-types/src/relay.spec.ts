import { describe, expect, it } from 'vitest';
import { isPrivateAddress, SafeRelayUrlSchema } from './relay.js';

const allowed = (url: string) => SafeRelayUrlSchema.safeParse(url).success;

describe('SafeRelayUrlSchema', () => {
  it.each([
    'wss://relay.example.com',
    'wss://relay.example.com:7777/path',
    // Names that merely start like a private IPv6 range.
    'wss://fd.example.com',
    'wss://fcrelay.example',
    'wss://8.8.8.8',
    'wss://172.15.0.1',
    'wss://172.32.0.1',
    'wss://100.63.0.1',
    'wss://100.128.0.1',
    'wss://192.0.1.1',
    'wss://[2606:4700::6810:85e5]',
    'wss://[::ffff:8.8.8.8]',
    'wss://[64:ff9b::8.8.8.8]',
  ])('allows %s', (url) => {
    expect(allowed(url)).toBe(true);
  });

  it.each([
    'ws://relay.example.com',
    'https://relay.example.com',
    'not a url',
    // Names
    'wss://localhost',
    'wss://localhost.',
    'wss://relay.localhost',
    // IPv4, also in other spellings
    'wss://127.0.0.1',
    'wss://127.0.0.1.',
    'wss://127.1',
    'wss://0x7f.0.0.1',
    'wss://2130706433',
    'wss://0.0.0.0',
    'wss://10.0.0.1',
    'wss://172.16.0.1',
    'wss://172.31.255.255',
    'wss://192.168.1.1',
    'wss://169.254.169.254',
    'wss://100.64.0.1',
    'wss://100.127.255.255',
    'wss://192.0.0.192',
    // IPv6
    'wss://[::]',
    'wss://[::1]',
    'wss://[0:0:0:0:0:0:0:1]',
    'wss://[fc00::1]',
    'wss://[FD12:3456::1]',
    'wss://[fe80::1]',
    'wss://[febf::1]',
    // IPv4 inside IPv6
    'wss://[::ffff:127.0.0.1]',
    'wss://[::ffff:7f00:1]',
    'wss://[0:0:0:0:0:ffff:7f00:0001]',
    'wss://[::ffff:0.0.0.0]',
    'wss://[::ffff:10.0.0.1]',
    'wss://[::ffff:172.16.0.1]',
    'wss://[::ffff:192.168.1.1]',
    'wss://[::ffff:169.254.169.254]',
    'wss://[::127.0.0.1]',
    'wss://[64:ff9b::127.0.0.1]',
    'wss://[2002:7f00:1::]',
    'wss://[::ffff:0:127.0.0.1]',
    'wss://[::ffff:192.0.0.192]',
    'wss://[64:ff9b:1::1]',
  ])('rejects %s', (url) => {
    expect(allowed(url)).toBe(false);
  });
});

describe('isPrivateAddress', () => {
  it.each(['8.8.8.8', '2606:4700::6810:85e5', '::ffff:8.8.8.8'])('lets %s through', (address) => {
    expect(isPrivateAddress(address)).toBe(false);
  });

  it.each([
    '127.0.0.1',
    '10.0.0.1',
    '::1',
    '::ffff:127.0.0.1',
    'fe80::1%en0',
    'not an address',
    '',
  ])('refuses "%s"', (address) => {
    expect(isPrivateAddress(address)).toBe(true);
  });
});
