import type { Tier, UserRole, UserStatus } from '../../generated/prisma/index.js';

/** The authenticated principal attached to each request after the auth guard runs. */
export interface UserContext {
  id: string;
  email: string;
  tier: Tier;
  status: UserStatus;
  role: UserRole;
}

/** JWT access-token claims. `sub` is the user id. */
export interface AccessTokenPayload {
  sub: string;
  email: string;
  tier: Tier;
}

/** Token bundle returned by register/login/refresh. */
export interface AuthTokens {
  accessToken: string;
  refreshToken: string;
  tokenType: 'Bearer';
  expiresIn: number;
}

/** Result of minting an opaque desktop/CLI token — the raw value is shown only once. */
export interface MintedApiToken {
  id: string;
  token: string;
  tokenPrefix: string;
  name: string | null;
}
