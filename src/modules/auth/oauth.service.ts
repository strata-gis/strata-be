import { generateCodeVerifier, generateState } from 'arctic';
import { badRequest } from '../../core/errors.js';
import { hashToken } from '../../core/tokens.js';
import type { OAuthProvider } from '../../generated/prisma/index.js';
import type { CreditsService } from '../credits/credits.service.js';
import type { AuthService } from './auth.service.js';
import type { AuthRepository } from './auth.repository.js';
import type { OAuthFlow, OAuthIdentityClaims, OAuthProviderName, OAuthRegistry } from './oauth.providers.js';

const STATE_TTL_SECONDS = 600;
const toEnum = (provider: OAuthProviderName): OAuthProvider => (provider === 'google' ? 'GOOGLE' : 'APPLE');

export interface OAuthServiceDeps {
  authService: Pick<AuthService, 'mintApiToken'>;
  repo: Pick<
    AuthRepository,
    | 'findOAuthIdentity'
    | 'createOAuthIdentity'
    | 'createOAuthUserWithAccount'
    | 'findUserByEmail'
    | 'createOAuthState'
    | 'consumeOAuthState'
  >;
  creditsService: Pick<CreditsService, 'grantSignupStarter'>;
  registry: OAuthRegistry;
}

export interface OAuthCallbackResult {
  token: string;
  email: string;
}

const escapeHtml = (value: string): string =>
  value.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** Minimal page that shows the minted session token for the user to paste into Strata Desktop. */
export function renderTokenPage(result: OAuthCallbackResult): string {
  const token = escapeHtml(result.token);
  const email = escapeHtml(result.email);
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Strata — sign-in complete</title>
<style>body{font-family:system-ui,sans-serif;max-width:34rem;margin:3rem auto;padding:0 1rem;color:#111}
code{display:block;word-break:break-all;background:#f4f4f5;border:1px solid #e4e4e7;border-radius:8px;padding:.75rem;font-size:.9rem}
button{margin-top:.75rem;padding:.5rem .9rem;border:0;border-radius:8px;background:#111;color:#fff;cursor:pointer}
.muted{color:#666;font-size:.9rem}</style></head>
<body><h1>You're signed in</h1>
<p class="muted">Signed in as <strong>${email}</strong>. Copy this session token and paste it into Strata Desktop → Plan settings.</p>
<code id="t">${token}</code>
<button onclick="navigator.clipboard.writeText(document.getElementById('t').textContent).then(()=>{this.textContent='Copied'})">Copy token</button>
<p class="muted">Keep it secret — it grants access to your account.</p></body></html>`;
}

/**
 * OAuth social-login orchestration. Owns the CSRF/PKCE state lifecycle (Postgres, one-shot, 600s TTL),
 * provider-agnostic identity resolution (link by verified email or create an OAuth-only user), and
 * minting the opaque session token the desktop stores. Provider crypto lives in `oauth.providers.ts`.
 */
export function createOAuthService(deps: OAuthServiceDeps) {
  const { authService, repo, creditsService, registry } = deps;

  const requireFlow = (provider: OAuthProviderName): OAuthFlow => {
    const flow = registry[provider];
    if (!flow) {
      throw badRequest(`Provider ${provider} is not configured`, 'provider_not_configured');
    }
    return flow;
  };

  async function resolveUserId(provider: OAuthProviderName, claims: OAuthIdentityClaims): Promise<string> {
    const providerEnum = toEnum(provider);
    const identity = await repo.findOAuthIdentity(providerEnum, claims.subject);
    if (identity) {
      return identity.userId;
    }
    const existing = await repo.findUserByEmail(claims.email);
    if (existing) {
      await repo.createOAuthIdentity({ userId: existing.id, provider: providerEnum, subject: claims.subject });
      return existing.id;
    }
    try {
      const created = await repo.createOAuthUserWithAccount({
        email: claims.email,
        provider: providerEnum,
        subject: claims.subject,
      });
      if (created.account) {
        await creditsService.grantSignupStarter(created.account.id); // idempotent, never throws
      }
      return created.id;
    } catch (error) {
      // Concurrent first-login race: another request created the user/identity. Re-resolve.
      if ((error as { code?: string }).code === 'P2002') {
        const linked = await repo.findOAuthIdentity(providerEnum, claims.subject);
        if (linked) return linked.userId;
        const byEmail = await repo.findUserByEmail(claims.email);
        if (byEmail) return byEmail.id;
      }
      throw error;
    }
  }

  return {
    /** Builds the provider authorization URL and persists the CSRF/PKCE state. */
    async start(provider: OAuthProviderName): Promise<string> {
      const flow = requireFlow(provider);
      const state = generateState();
      const codeVerifier = generateCodeVerifier();
      await repo.createOAuthState({
        stateHash: hashToken(state),
        provider: toEnum(provider),
        codeVerifier,
        expiresAt: new Date(Date.now() + STATE_TTL_SECONDS * 1000),
      });
      return flow.authorizationUrl({ state, codeVerifier }).toString();
    },

    /** Validates the callback, resolves/creates the identity, and mints a session token. */
    async handleCallback(
      provider: OAuthProviderName,
      input: { code?: string; state?: string; error?: string },
    ): Promise<OAuthCallbackResult> {
      if (input.error) {
        throw badRequest(`Provider returned an error: ${input.error}`, 'oauth_denied');
      }
      if (!input.code || !input.state) {
        throw badRequest('Missing code or state', 'oauth_invalid_callback');
      }
      const stored = await repo.consumeOAuthState(hashToken(input.state), new Date());
      if (!stored) {
        throw badRequest('Invalid or expired state', 'oauth_state_invalid');
      }
      if (stored.provider !== toEnum(provider)) {
        throw badRequest('State does not match provider', 'oauth_state_mismatch');
      }

      const flow = requireFlow(provider);
      const claims = await flow.validate({ code: input.code, codeVerifier: stored.codeVerifier });
      if (!claims.subject) {
        throw badRequest('Provider did not return a subject', 'oauth_invalid_identity');
      }
      if (!claims.email) {
        throw badRequest('Provider did not return an email', 'oauth_email_missing');
      }
      if (!claims.emailVerified) {
        throw badRequest('Provider email is not verified', 'oauth_email_unverified');
      }

      const userId = await resolveUserId(provider, claims);
      const minted = await authService.mintApiToken(userId, `oauth-${provider}`);
      return { token: minted.token, email: claims.email };
    },
  };
}

export type OAuthService = ReturnType<typeof createOAuthService>;
