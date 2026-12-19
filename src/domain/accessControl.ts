/**
 * Central UI/API visibility policy for infrastructure control-plane surfaces.
 *
 * Infrastructure operations expose cluster, network fabric, image factory,
 * model gateway credentials and high-risk approvals. They are visible only to
 * authenticated operations or administrator roles. Anonymous visitors and
 * ordinary assistant users must never see these surfaces.
 */
export const OPS_ADMIN_ROLES = ['PLATFORM_ADMIN', 'ORG_ADMIN', 'OPERATOR', 'APPROVER'] as const;

export function canAccessInfrastructureSurface(input: {
  authenticated: boolean;
  role?: string | null;
}): boolean {
  if (!input.authenticated) return false;
  return (OPS_ADMIN_ROLES as readonly string[]).includes(String(input.role || '').toUpperCase());
}
