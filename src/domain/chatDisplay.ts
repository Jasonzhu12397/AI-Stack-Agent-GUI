// User-facing chat metadata. Control-plane routing details such as
// "auto -> provider-model" and deterministic fallback engines are internal
// implementation details and must not leak into the transcript.

const INTERNAL_MODEL_PATTERN = /fake|deterministic|sandbox|internal|fallback/i;
const AUTO_ROUTE_PATTERN = /^auto(?:\s*(?:->|→|\/)\s*.*)?$/i;

export function shouldDisplayChatModel(modelId: string | null | undefined): boolean {
  const value = String(modelId || '').trim();
  if (!value) return false;
  if (AUTO_ROUTE_PATTERN.test(value)) return false;
  if (INTERNAL_MODEL_PATTERN.test(value)) return false;
  return true;
}

export function formatChatAgentRole(role: string | null | undefined, isZh: boolean): string {
  const value = String(role || '').trim();
  if (value === 'External AI' || value === 'Cloud Control Agent') {
    return isZh ? 'AI 助手' : 'AI Assistant';
  }
  return value || 'AI-Agent-Stack';
}
