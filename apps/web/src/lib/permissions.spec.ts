import { describe, expect, it } from 'vitest';
import { permissionLabel, requestedPermissions } from './permissions';

const uri = (query: string) => `nostrconnect://${'a'.repeat(64)}?${query}`;

describe('requestedPermissions', () => {
  it('lists what the app asks for, without duplicates and ungated methods', () => {
    const perms = 'sign_event:1,nip44_decrypt,get_public_key,sign_event:1,sign_event';
    expect(requestedPermissions(uri(`relay=wss://r.example&perms=${perms}&name=App`))).toEqual([
      { method: 'sign_event', kind: 1 },
      { method: 'nip44_decrypt' },
      { method: 'sign_event' },
    ]);
  });

  it('decodes an encoded list', () => {
    expect(requestedPermissions(uri('perms=sign_event%3A1%2Cnip04_decrypt'))).toEqual([
      { method: 'sign_event', kind: 1 },
      { method: 'nip04_decrypt' },
    ]);
  });

  it('is empty when the app only asks for methods that are always available', () => {
    expect(requestedPermissions(uri('perms=get_public_key'))).toEqual([]);
  });

  it.each([uri(''), uri('perms='), uri('perms=unknown'), 'bunker://x?perms=sign_event', ''])(
    'is null when nothing is asked: %s',
    (value) => {
      expect(requestedPermissions(value)).toBeNull();
    },
  );
});

describe('permissionLabel', () => {
  it('says so when signing is allowed for every kind', () => {
    expect(permissionLabel({ method: 'sign_event', kind: 0 })).toBe('sign_event:0');
    expect(permissionLabel({ method: 'sign_event', kind: null })).toBe('sign_event (all kinds)');
    expect(permissionLabel({ method: 'nip44_decrypt' })).toBe('nip44_decrypt');
  });
});
