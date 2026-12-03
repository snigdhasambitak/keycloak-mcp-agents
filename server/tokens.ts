import type { OAuthTokenVerifier } from '@modelcontextprotocol/express';
import type { AuthInfo } from '@modelcontextprotocol/server';
import { OAuthError, OAuthErrorCode } from '@modelcontextprotocol/server';
import { createRemoteJWKSet, errors, jwtVerify } from 'jose';

export interface TokenClaims {
  sub?: string;
  client_id?: string;
  azp?: string;
  scope?: string;
  exp?: number;
  aud?: string | string[];
  preferred_username?: string;
  roles?: string[];
}

export interface Caller {
  agent: string;
  user?: string;
  subject?: string;
  roles: string[];
}

const HTTP_TIMEOUT_MS = 5000;

export function toAuthInfo(token: string, claims: TokenClaims, resourceUrl: URL): AuthInfo {
  const clientId = claims.client_id ?? claims.azp;
  if (!clientId || !claims.exp) throw new OAuthError(OAuthErrorCode.InvalidToken, 'Token has no client or expiry');
  const audiences = Array.isArray(claims.aud) ? claims.aud : claims.aud ? [claims.aud] : [];
  const resource = audiences.find((a) => a.replace(/\/$/, '') === resourceUrl.href.replace(/\/$/, ''));
  const username = claims.preferred_username;
  if (!username) throw new OAuthError(OAuthErrorCode.InvalidToken, 'Token has no preferred_username');
  const user = username === `service-account-${clientId}` ? undefined : username;
  return {
    token,
    clientId,
    scopes: claims.scope ? claims.scope.split(' ') : [],
    expiresAt: claims.exp,
    resource: resource ? new URL(resource) : undefined,
    extra: { user, subject: claims.sub, roles: claims.roles ?? [] },
  };
}

export function callerOf(authInfo: AuthInfo | undefined): Caller {
  if (!authInfo) return { agent: 'shared-key', roles: [] };
  const extra = authInfo.extra as { user?: string; subject?: string; roles?: string[] } | undefined;
  return { agent: authInfo.clientId, user: extra?.user, subject: extra?.subject, roles: extra?.roles ?? [] };
}

export function introspectionVerifier(introspectionUrl: string, resourceUrl: URL, clientSecret: string): OAuthTokenVerifier {
  return {
    async verifyAccessToken(token) {
      const response = await fetch(introspectionUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ client_id: resourceUrl.href, client_secret: clientSecret, token }),
        signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
      });
      if (!response.ok) throw new Error(`Keycloak introspection returned HTTP ${response.status}`);
      const claims = (await response.json()) as TokenClaims & { active: boolean };
      if (!claims.active) throw new OAuthError(OAuthErrorCode.InvalidToken, 'Token is not active');
      return toAuthInfo(token, claims, resourceUrl);
    },
  };
}

export function localJwtVerifier(jwksUrl: string, issuer: string, resourceUrl: URL): OAuthTokenVerifier {
  const keys = createRemoteJWKSet(new URL(jwksUrl), { timeoutDuration: HTTP_TIMEOUT_MS });
  return {
    async verifyAccessToken(token) {
      try {
        const { payload } = await jwtVerify(token, keys, { issuer, audience: resourceUrl.href });
        return toAuthInfo(token, payload as TokenClaims, resourceUrl);
      } catch (error) {
        if (error instanceof errors.JOSEError && !(error instanceof errors.JWKSTimeout)) {
          throw new OAuthError(OAuthErrorCode.InvalidToken, error.message);
        }
        throw error;
      }
    },
  };
}
