import 'dotenv/config';
import { createHash } from 'node:crypto';
import { z } from 'zod';

/**
 * Environment configuration, validated once at boot.
 *
 * In production every secret (JWT_SECRET, KEY_ENCRYPTION_KEY, ISSUER_API_KEY)
 * must be supplied explicitly. Development/test fallbacks exist only so the
 * demo boots with zero setup and emit warnings.
 *
 * Secret values are never included in error messages or logs.
 */

const HEX_32 = /^[0-9a-fA-F]{64}$/;
// 32 bytes as base64: 44 chars with padding, 43 without (URL-safe or standard)
const BASE64_32 = /^[A-Za-z0-9+/]{43}={0,2}$/;

const DEMO_JWT_SECRET = 'verishield-dev-jwt-secret-change-me';
const DEMO_ISSUER_API_KEY = '0000000000000000000000000000000000000000000000000000';
const PLACEHOLDER_ISSUER_API_KEY = 'REPLACE_WITH_RANDOM_64_HEX_CHARS';

const KNOWN_DEMO_OR_PLACEHOLDER = new Set([
  'change-me',
  'change-me-to-a-long-random-string',
  'demo',
  'development',
  'dev',
  'placeholder',
  'replace-me',
  DEMO_JWT_SECRET.toLowerCase(),
  DEMO_ISSUER_API_KEY.toLowerCase(),
  PLACEHOLDER_ISSUER_API_KEY.toLowerCase(),
]);

function isKnownDemoOrPlaceholder(value: string): boolean {
  return KNOWN_DEMO_OR_PLACEHOLDER.has(value.toLowerCase().trim());
}

/** All-zero 32-byte key, hex and base64 encodings. */
const ALL_ZERO_HEX_32 = '0'.repeat(64);
const ALL_ZERO_B64_32 = Buffer.alloc(32).toString('base64');

/** Known placeholder encryption key patterns. */
const PLACEHOLDER_ENCRYPTION_KEYS = new Set([
  ALL_ZERO_HEX_32,
  'REPLACE_WITH_64_HEX_OR_44_CHAR_BASE64'.toLowerCase(),
  'replace-with-64-hex-or-44-char-base64',
  ALL_ZERO_B64_32.toLowerCase(),
]);

/** Development-derived encryption key (sha256 of "verishield:kek:" + default JWT_SECRET). */
const DEV_DERIVED_ENCRYPTION_KEY = createHash('sha256')
  .update(`verishield:kek:${DEMO_JWT_SECRET}`)
  .digest();

const EnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(4000),
  DATABASE_PATH: z.string().default('./data/issuer.sqlite'),
  JWT_SECRET: z.string().optional(),
  JWT_EXPIRES_IN: z.string().default('8h'),
  KEY_ENCRYPTION_KEY: z.string().optional(),
  BCRYPT_ROUNDS: z.coerce.number().int().min(4).max(15).default(10),
  NETWORK_ID: z.enum(['undeployed', 'preview', 'preprod', 'mainnet']).default('undeployed'),
  CONTRACT_ADDRESS: z.string().optional(),
  CORS_ORIGIN: z.string().default('http://localhost:3000'),
  AUTH_RATE_LIMIT_WINDOW_MS: z.coerce.number().int().positive().default(15 * 60 * 1000),
  AUTH_RATE_LIMIT_MAX: z.coerce.number().int().positive().default(20),
  ISSUER_API_KEY: z.string().optional(),
});

function validateJwtSecret(secret: string | undefined, isProd: boolean): string {
  if (!secret) {
    if (isProd) {
      throw new Error('JWT_SECRET is required in production');
    }
    console.warn('[config] JWT_SECRET unset — using development default');
    return DEMO_JWT_SECRET;
  }
  if (secret === DEMO_JWT_SECRET || isKnownDemoOrPlaceholder(secret)) {
    if (isProd) {
      throw new Error('JWT_SECRET must not be a default or placeholder value');
    }
    console.warn('[config] using a default JWT_SECRET — set a real one before deploying');
    return secret;
  }
  if (Buffer.byteLength(secret, 'utf8') < 32) {
    throw new Error('JWT_SECRET must be at least 32 bytes');
  }
  return secret;
}

function resolveEncryptionKey(
  raw: string | undefined,
  jwtSecret: string,
  isProd: boolean,
): Buffer {
  const trimmed = raw?.trim();
  if (!trimmed) {
    if (isProd) {
      throw new Error('KEY_ENCRYPTION_KEY is required in production');
    }
    console.warn('[config] KEY_ENCRYPTION_KEY unset — deriving a demo key from JWT_SECRET');
    return createHash('sha256').update(`verishield:kek:${jwtSecret}`).digest();
  }

  // Reject known bad placeholder keys before format validation, so placeholder
  // values that are not valid hex or base64 are still caught.
  const lower = trimmed.toLowerCase();
  if (PLACEHOLDER_ENCRYPTION_KEYS.has(lower)) {
    throw new Error('KEY_ENCRYPTION_KEY must not be an all-zero, placeholder, or development-derived key');
  }

  let decoded: Buffer;
  if (HEX_32.test(trimmed)) {
    decoded = Buffer.from(trimmed, 'hex');
  } else if (BASE64_32.test(trimmed)) {
    decoded = Buffer.from(trimmed, 'base64');
    if (decoded.length !== 32) {
      throw new Error('KEY_ENCRYPTION_KEY must be 32 bytes as hex (64 chars) or base64');
    }
  } else {
    throw new Error('KEY_ENCRYPTION_KEY must be 32 bytes as hex (64 chars) or base64');
  }

  // Reject an all-zero decoded key regardless of encoding.
  if (decoded.length === 32 && decoded.every((b) => b === 0)) {
    throw new Error('KEY_ENCRYPTION_KEY must not be an all-zero, placeholder, or development-derived key');
  }
  // Reject the development-derived key (sha256 of "verishield:kek:" + default JWT_SECRET).
  if (decoded.length === 32 && decoded.equals(DEV_DERIVED_ENCRYPTION_KEY)) {
    throw new Error('KEY_ENCRYPTION_KEY must not be an all-zero, placeholder, or development-derived key');
  }

  return decoded;
}

function validateIssuerApiKey(key: string | undefined, isProd: boolean): string | undefined {
  if (!key) {
    if (isProd) {
      throw new Error('ISSUER_API_KEY is required in production');
    }
    return undefined;
  }
  if (key === DEMO_ISSUER_API_KEY || key === PLACEHOLDER_ISSUER_API_KEY || isKnownDemoOrPlaceholder(key)) {
    if (isProd) {
      throw new Error('ISSUER_API_KEY must not be a default or placeholder value');
    }
    console.warn('[config] using a default ISSUER_API_KEY — set a real one before deploying');
  }
  return key;
}

export function loadConfig(
  env: Record<string, string | undefined> = process.env as Record<string, string | undefined>,
) {
  const parsed = EnvSchema.safeParse(env);
  if (!parsed.success) {
    throw new Error('Invalid environment configuration');
  }
  const e = parsed.data;
  const isProd = e.NODE_ENV === 'production';

  const jwtSecret = validateJwtSecret(e.JWT_SECRET, isProd);
  const encryptionKey = resolveEncryptionKey(e.KEY_ENCRYPTION_KEY, jwtSecret, isProd);
  const issuerApiKey = validateIssuerApiKey(e.ISSUER_API_KEY, isProd);

  return {
    nodeEnv: e.NODE_ENV,
    isProd,
    port: e.PORT,
    databasePath: e.DATABASE_PATH,
    jwt: { secret: jwtSecret, expiresIn: e.JWT_EXPIRES_IN },
    encryptionKey,
    bcryptRounds: e.BCRYPT_ROUNDS,
    networkId: e.NETWORK_ID,
    contractAddress: e.CONTRACT_ADDRESS,
    corsOrigin: e.CORS_ORIGIN,
    issuerApiKey,
    authRateLimit: {
      windowMs: e.AUTH_RATE_LIMIT_WINDOW_MS,
      max: e.AUTH_RATE_LIMIT_MAX,
    },
  } as const;
}

export const config = loadConfig();
export type AppConfig = ReturnType<typeof loadConfig>;
