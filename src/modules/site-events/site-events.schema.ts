import { Type, type Static } from 'typebox';

export const SITE_EVENT_SOURCES = ['home', 'guide', 'blog'] as const;
export const SITE_EVENT_PLATFORMS = ['macos', 'windows', 'linux', 'unknown'] as const;

export type SiteEventSource = (typeof SITE_EVENT_SOURCES)[number];
export type SiteEventPlatform = (typeof SITE_EVENT_PLATFORMS)[number];

export const SiteEventBody = Type.Object(
  {
    source: Type.Union([Type.Literal('home'), Type.Literal('guide'), Type.Literal('blog')]),
    platform: Type.Union([
      Type.Literal('macos'),
      Type.Literal('windows'),
      Type.Literal('linux'),
      Type.Literal('unknown'),
    ]),
  },
  { $id: 'SiteEventBody', additionalProperties: false },
);

export const SiteEventResponse = Type.Object(
  { ok: Type.Literal(true) },
  { $id: 'SiteEventResponse' },
);

export type SiteEventBody = Static<typeof SiteEventBody>;
export type SiteEventResponse = Static<typeof SiteEventResponse>;

export function utcDay(now: Date): string {
  return now.toISOString().slice(0, 10);
}

export function isSiteEventSource(value: string): value is SiteEventSource {
  return (SITE_EVENT_SOURCES as readonly string[]).includes(value);
}

export function isSiteEventPlatform(value: string): value is SiteEventPlatform {
  return (SITE_EVENT_PLATFORMS as readonly string[]).includes(value);
}
