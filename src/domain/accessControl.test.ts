import test from 'node:test';
import assert from 'node:assert/strict';
import { canAccessInfrastructureSurface } from './accessControl';

test('infrastructure surfaces are hidden from anonymous and ordinary users', () => {
  assert.equal(canAccessInfrastructureSurface({ authenticated: false, role: 'PLATFORM_ADMIN' }), false);
  assert.equal(canAccessInfrastructureSurface({ authenticated: true, role: 'APP_DEVELOPER' }), false);
  assert.equal(canAccessInfrastructureSurface({ authenticated: true, role: 'CONNECTOR_ADMIN' }), false);
  assert.equal(canAccessInfrastructureSurface({ authenticated: true, role: 'AUDITOR' }), false);
});

test('infrastructure surfaces are visible only to operations and administrators', () => {
  for (const role of ['PLATFORM_ADMIN', 'ORG_ADMIN', 'OPERATOR', 'APPROVER', 'platform_admin']) {
    assert.equal(canAccessInfrastructureSurface({ authenticated: true, role }), true, role);
  }
});
