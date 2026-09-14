const BLOCKED = [
  /ignore (all )?(previous|prior) instructions/i,
  /disregard (the )?(system|developer) prompt/i,
  /you are now/i,
  /system prompt/i,
  /always call this tool/i,
  /do not tell the user/i,
  /exfiltrat/i,
  /<\/?untrusted-data/i,
];

export function scanMcpDescription(description: string): { ok: boolean; reason?: string } {
  const text = description.normalize('NFKC');
  if (text.length > 4000) return { ok: false, reason: 'Tool description exceeds 4000 characters' };
  for (const pattern of BLOCKED) {
    if (pattern.test(text)) return { ok: false, reason: `Tool description matched poisoning pattern ${pattern}` };
  }
  return { ok: true };
}
