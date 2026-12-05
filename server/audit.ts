import type { NextFunction, Request, Response } from 'express';

export interface AuditEvent {
  agent: string;
  user?: string;
  subject?: string;
  roles?: string[];
  tool: string;
  outcome: 'allowed' | 'denied' | 'failed' | 'token refused';
  args?: Record<string, unknown>;
  reason?: string;
}

export function audit({ roles: _roles, ...event }: AuditEvent): void {
  console.log(JSON.stringify({ time: new Date().toISOString(), ...event }));
}

function claimedAgent(authorization: string): string {
  const payload = authorization.replace(/^Bearer\s+/i, '').split('.')[1];
  if (!payload) return 'unknown';
  try {
    const claims = JSON.parse(Buffer.from(payload, 'base64url').toString()) as { azp?: string };
    return claims.azp ? `${claims.azp} (claimed, unverified)` : 'unknown';
  } catch {
    return 'unknown';
  }
}

function reasonFrom(challenge: string | undefined): string | undefined {
  return challenge?.match(/error_description="([^"]*)"/)?.[1];
}

export function auditRefusedTokens(req: Request, res: Response, next: NextFunction): void {
  const authorization = req.headers.authorization;
  if (authorization) {
    res.on('finish', () => {
      if (res.statusCode !== 401) return;
      audit({
        agent: claimedAgent(authorization),
        tool: '-',
        outcome: 'token refused',
        reason: reasonFrom(res.getHeader('www-authenticate')?.toString()) ?? 'invalid token',
      });
    });
  }
  next();
}
