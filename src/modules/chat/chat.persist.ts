export const MANAGED_INBOX_FINGERPRINT = 'managed-inbox';
export const MANAGED_INBOX_NAME = 'Managed chat';
export const PERSIST_CONTENT_CAP = 32_000;

// WKT with coordinates: a geometry keyword, an optional Z/M/ZM suffix (QGIS
// writes "PointZ (…)"), then parentheses that open on a coordinate pair. The
// coordinate requirement keeps layer descriptions such as
// "Polygon (2.031 feature)" or "MultiPolygon (EPSG:3003)" readable.
const GIS_TEXT_PATTERN =
  /\b(?:POINT|POLYGON|LINESTRING|MULTIPOINT|MULTIPOLYGON|MULTILINESTRING|GEOMETRYCOLLECTION)(?:\s*(?:ZM|Z|M))?\s*\(\s*(?:\(\s*)*-?\d+(?:\.\d+)?(?:e[-+]?\d+)?\s+-?\d[-+\d\s.,()e]*\)/gi;
const WKT_SRID_PATTERN = /\bSRID=\d+;/gi;
const IMAGE_DATA_URL_PATTERN = /data:image\/[a-zA-Z0+.-]+;base64,[A-Za-z0-9+/=\s]+/g;
const LONG_BASE64_PATTERN = /(?:[A-Za-z0-9+/]{80,}={0,2})/g;

// Most specific key first: the explicit cloud-sync sessionId, then the
// per-conversation session_id, then agentClientSessionId. Strata Desktop sends
// one agentClientSessionId per app launch, shared by every conversation, so it
// is only a fallback for clients that send nothing narrower.
export function resolvePersistSessionId(input: {
  sessionId?: string;
  agentClientSessionId?: string;
  session_id?: string;
  requestId: string;
}): string {
  return input.sessionId || input.session_id || input.agentClientSessionId || `req:${input.requestId}`;
}

export function conversationTitle(text: string): string {
  const trimmed = text.replace(/\s+/g, ' ').trim();
  if (!trimmed) return 'Untitled chat';
  return trimmed.length <= 80 ? trimmed : `${trimmed.slice(0, 79)}…`;
}

export function sanitizePersistedText(text: string | undefined): string | undefined {
  if (text == null) return undefined;
  const redacted = text
    .replace(IMAGE_DATA_URL_PATTERN, '[image omitted]')
    .replace(GIS_TEXT_PATTERN, '[geometry redacted]')
    .replace(WKT_SRID_PATTERN, '')
    .replace(LONG_BASE64_PATTERN, '[binary omitted]');
  return redacted.length > PERSIST_CONTENT_CAP ? redacted.slice(0, PERSIST_CONTENT_CAP) : redacted;
}
