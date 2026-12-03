import { Logger } from '@nestjs/common';

const logger = new Logger('JwtSecrets');

// فقط برای توسعهٔ محلی بدون .env؛ در production هرگز استفاده نمی‌شود.
const DEV_FALLBACK = {
  access: 'dev-only-access-secret-change-me',
  refresh: 'dev-only-refresh-secret-change-me',
} as const;

function read(envName: 'JWT_SECRET' | 'JWT_REFRESH_SECRET', fallback: string): string {
  const value = process.env[envName]?.trim();
  if (value) return value;
  if (process.env.NODE_ENV === 'production') {
    // fail-fast: بدون secret، توکن قابل جعل می‌شد
    throw new Error(`${envName} is required in production`);
  }
  logger.warn(`${envName} is not set; using an insecure development fallback`);
  return fallback;
}

/** secret امضای access token (از env خوانده می‌شود، نه hardcode). */
export const getJwtAccessSecret = () => read('JWT_SECRET', DEV_FALLBACK.access);

/** secret امضای refresh token. */
export const getJwtRefreshSecret = () => read('JWT_REFRESH_SECRET', DEV_FALLBACK.refresh);
