/**
 * Security regression tests for production secret hardening.
 *
 * Uses synthetic test-only credentials. No real secrets are used or disclosed.
 */

import { describe, expect, it, vi } from 'vitest';

// Dynamically import loadConfig to avoid module-level `config = loadConfig()`
// executing with production env vars before tests can set them up.
async function loadConfigModule() {
  const mod = await import('../packages/issuer-api/src/config.js');
  return mod.loadConfig;
}

const VALID_JWT_SECRET = 'xK9mP2vR5nT8wY3zA7cD4eF6gH8jK1lM';
const VALID_ENCRYPTION_KEY_HEX = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
const VALID_ISSUER_API_KEY = 'ab' + 'cd'.repeat(31); // 64 valid hex chars = 32 bytes

describe('Production configuration validation', () => {
  it('1. rejects missing JWT_SECRET', async () => {
    const loadConfig = await loadConfigModule();
    expect(() =>
      loadConfig({ NODE_ENV: 'production', JWT_SECRET: undefined }),
    ).toThrow('JWT_SECRET is required in production');
  });

  it('2. rejects default JWT_SECRET', async () => {
    const loadConfig = await loadConfigModule();
    expect(() =>
      loadConfig({
        NODE_ENV: 'production',
        JWT_SECRET: 'verishield-dev-jwt-secret-change-me',
        KEY_ENCRYPTION_KEY: VALID_ENCRYPTION_KEY_HEX,
        ISSUER_API_KEY: VALID_ISSUER_API_KEY,
      }),
    ).toThrow('JWT_SECRET must not be a default or placeholder value');
  });

  it('3. rejects insufficient-length JWT_SECRET', async () => {
    const loadConfig = await loadConfigModule();
    expect(() =>
      loadConfig({
        NODE_ENV: 'production',
        JWT_SECRET: 'short',
        KEY_ENCRYPTION_KEY: VALID_ENCRYPTION_KEY_HEX,
        ISSUER_API_KEY: VALID_ISSUER_API_KEY,
      }),
    ).toThrow('JWT_SECRET must be at least 32 bytes');
  });

  it('4. rejects missing encryption key in production', async () => {
    const loadConfig = await loadConfigModule();
    expect(() =>
      loadConfig({
        NODE_ENV: 'production',
        JWT_SECRET: VALID_JWT_SECRET,
        KEY_ENCRYPTION_KEY: undefined,
        ISSUER_API_KEY: VALID_ISSUER_API_KEY,
      }),
    ).toThrow('KEY_ENCRYPTION_KEY is required in production');
  });

  it('5. rejects malformed encryption key', async () => {
    const loadConfig = await loadConfigModule();
    expect(() =>
      loadConfig({
        NODE_ENV: 'production',
        JWT_SECRET: VALID_JWT_SECRET,
        KEY_ENCRYPTION_KEY: 'not-valid-hex-or-base64!!!',
        ISSUER_API_KEY: VALID_ISSUER_API_KEY,
      }),
    ).toThrow('KEY_ENCRYPTION_KEY must be 32 bytes as hex (64 chars) or base64');
  });

  it('6. rejects incorrect decoded key length', async () => {
    const loadConfig = await loadConfigModule();
    // 16 bytes as hex (32 chars) — not 32 bytes
    expect(() =>
      loadConfig({
        NODE_ENV: 'production',
        JWT_SECRET: VALID_JWT_SECRET,
        KEY_ENCRYPTION_KEY: '0123456789abcdef0123456789abcdef',
        ISSUER_API_KEY: VALID_ISSUER_API_KEY,
      }),
    ).toThrow('KEY_ENCRYPTION_KEY must be 32 bytes as hex (64 chars) or base64');
  });

  it('7. rejects known demo encryption keys', async () => {
    const loadConfig = await loadConfigModule();
    expect(() =>
      loadConfig({
        NODE_ENV: 'production',
        JWT_SECRET: VALID_JWT_SECRET,
        KEY_ENCRYPTION_KEY: 'change-me-to-a-long-random-string',
        ISSUER_API_KEY: VALID_ISSUER_API_KEY,
      }),
    ).toThrow('KEY_ENCRYPTION_KEY must be 32 bytes as hex (64 chars) or base64');
  });

  it('7a. rejects all-zero hex encryption key', async () => {
    const loadConfig = await loadConfigModule();
    expect(() =>
      loadConfig({
        NODE_ENV: 'production',
        JWT_SECRET: VALID_JWT_SECRET,
        KEY_ENCRYPTION_KEY: '0'.repeat(64),
        ISSUER_API_KEY: VALID_ISSUER_API_KEY,
      }),
    ).toThrow('KEY_ENCRYPTION_KEY must not be an all-zero, placeholder, or development-derived key');
  });

  it('7b. rejects all-zero base64 encryption key', async () => {
    const loadConfig = await loadConfigModule();
    expect(() =>
      loadConfig({
        NODE_ENV: 'production',
        JWT_SECRET: VALID_JWT_SECRET,
        KEY_ENCRYPTION_KEY: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',
        ISSUER_API_KEY: VALID_ISSUER_API_KEY,
      }),
    ).toThrow('KEY_ENCRYPTION_KEY must not be an all-zero, placeholder, or development-derived key');
  });

  it('7c. rejects placeholder encryption key', async () => {
    const loadConfig = await loadConfigModule();
    expect(() =>
      loadConfig({
        NODE_ENV: 'production',
        JWT_SECRET: VALID_JWT_SECRET,
        KEY_ENCRYPTION_KEY: 'REPLACE_WITH_64_HEX_OR_44_CHAR_BASE64',
        ISSUER_API_KEY: VALID_ISSUER_API_KEY,
      }),
    ).toThrow('KEY_ENCRYPTION_KEY must not be an all-zero, placeholder, or development-derived key');
  });

  it('7d. rejects development-derived encryption key', async () => {
    const loadConfig = await loadConfigModule();
    const crypto = await import('node:crypto');
    const devDerivedKey = crypto
      .createHash('sha256')
      .update(`verishield:kek:verishield-dev-jwt-secret-change-me`)
      .digest('hex');
    expect(() =>
      loadConfig({
        NODE_ENV: 'production',
        JWT_SECRET: VALID_JWT_SECRET,
        KEY_ENCRYPTION_KEY: devDerivedKey,
        ISSUER_API_KEY: VALID_ISSUER_API_KEY,
      }),
    ).toThrow('KEY_ENCRYPTION_KEY must not be an all-zero, placeholder, or development-derived key');
  });

  it('7e. rejects development-derived encryption key in base64 encoding', async () => {
    const loadConfig = await loadConfigModule();
    const crypto = await import('node:crypto');
    const devDerivedKeyB64 = crypto
      .createHash('sha256')
      .update(`verishield:kek:verishield-dev-jwt-secret-change-me`)
      .digest()
      .toString('base64');
    // 32 bytes -> 44-char base64 with padding
    expect(devDerivedKeyB64.length).toBe(44);
    expect(() =>
      loadConfig({
        NODE_ENV: 'production',
        JWT_SECRET: VALID_JWT_SECRET,
        KEY_ENCRYPTION_KEY: devDerivedKeyB64,
        ISSUER_API_KEY: VALID_ISSUER_API_KEY,
      }),
    ).toThrow('KEY_ENCRYPTION_KEY must not be an all-zero, placeholder, or development-derived key');
  });

  it('8. accepts correctly configured production secrets', async () => {
    const loadConfig = await loadConfigModule();
    const cfg = loadConfig({
      NODE_ENV: 'production',
      JWT_SECRET: VALID_JWT_SECRET,
      KEY_ENCRYPTION_KEY: VALID_ENCRYPTION_KEY_HEX,
      ISSUER_API_KEY: VALID_ISSUER_API_KEY,
    });
    expect(cfg.isProd).toBe(true);
    expect(cfg.jwt.secret).toBe(VALID_JWT_SECRET);
    expect(cfg.encryptionKey.length).toBe(32);
    expect(cfg.issuerApiKey).toBeDefined();
  });

  it('9. development and test configuration remain functional', async () => {
    const loadConfig = await loadConfigModule();

    // Development with defaults
    const devCfg = loadConfig({ NODE_ENV: 'development' });
    expect(devCfg.isProd).toBe(false);
    expect(devCfg.jwt.secret).toBeDefined();

    // Test with defaults
    const testCfg = loadConfig({ NODE_ENV: 'test' });
    expect(testCfg.isProd).toBe(false);
    expect(testCfg.jwt.secret).toBeDefined();

    // Development with explicit secrets
    const devExplicit = loadConfig({
      NODE_ENV: 'development',
      JWT_SECRET: VALID_JWT_SECRET,
      KEY_ENCRYPTION_KEY: VALID_ENCRYPTION_KEY_HEX,
      ISSUER_API_KEY: VALID_ISSUER_API_KEY,
    });
    expect(devExplicit.isProd).toBe(false);
    expect(devExplicit.encryptionKey.length).toBe(32);
  });

  it('12. configuration errors do not disclose secret values', async () => {
    const loadConfig = await loadConfigModule();
    const testSecret = 'my-super-secret-jwt-key-that-is-at-least-32-bytes-long';
    try {
      loadConfig({
        NODE_ENV: 'production',
        JWT_SECRET: testSecret,
        KEY_ENCRYPTION_KEY: undefined,
        ISSUER_API_KEY: VALID_ISSUER_API_KEY,
      });
      throw new Error('should have thrown');
    } catch (error) {
      const message = String(error);
      expect(message).not.toContain(testSecret);
      expect(message).toContain('KEY_ENCRYPTION_KEY');
    }

    try {
      loadConfig({
        NODE_ENV: 'production',
        JWT_SECRET: undefined,
        KEY_ENCRYPTION_KEY: VALID_ENCRYPTION_KEY_HEX,
        ISSUER_API_KEY: VALID_ISSUER_API_KEY,
      });
      throw new Error('should have thrown');
    } catch (error) {
      const message = String(error);
      expect(message).not.toContain(testSecret);
      expect(message).toContain('JWT_SECRET');
    }
  });
});

describe('Production seed safety', () => {
  it('10. rejects predictable seed credentials even when SEED_FORCE_INSECURE=1', async () => {
    process.env.NODE_ENV = 'production';
    process.env.SEED_FORCE_INSECURE = '1';
    process.env.JWT_SECRET = VALID_JWT_SECRET;
    process.env.KEY_ENCRYPTION_KEY = VALID_ENCRYPTION_KEY_HEX;
    process.env.ISSUER_API_KEY = VALID_ISSUER_API_KEY;

    const { assertNotProduction } = await import('../packages/issuer-api/src/seed.js');

    expect(() => assertNotProduction()).toThrow(
      /refusing to seed predictable demo passwords in production/,
    );
  });

  it('11. rejected production seeding does not mutate the database', async () => {
    process.env.NODE_ENV = 'production';
    process.env.JWT_SECRET = VALID_JWT_SECRET;
    process.env.KEY_ENCRYPTION_KEY = VALID_ENCRYPTION_KEY_HEX;
    process.env.ISSUER_API_KEY = VALID_ISSUER_API_KEY;

    const { assertNotProduction } = await import('../packages/issuer-api/src/seed.js');

    // assertNotProduction only checks process.env — it imports no DB modules
    // and performs no writes. It is called before any database operation in main().
    expect(() => assertNotProduction()).toThrow();
  });

  it('11b. seed main() rejects production before migrate() or any db write', async () => {
    process.env.NODE_ENV = 'production';
    process.env.JWT_SECRET = VALID_JWT_SECRET;
    process.env.KEY_ENCRYPTION_KEY = VALID_ENCRYPTION_KEY_HEX;
    process.env.ISSUER_API_KEY = VALID_ISSUER_API_KEY;

    const migrateCalls: number[] = [];
    const dbDeleteCalls: string[] = [];

    // Intercept migrate and db operations to verify none run before the guard throws.
    const migrateModule = await import('../packages/issuer-api/src/db/migrate.js');
    const dbModule = await import('../packages/issuer-api/src/db/client.js');

    const migrateSpy = vi.spyOn(migrateModule, 'migrate').mockImplementation(() => {
      migrateCalls.push(1);
    });

    const dbDeleteSpy = vi.spyOn(dbModule.db, 'delete').mockImplementation(() => {
      dbDeleteCalls.push('intercepted');
      return { run: () => {} } as any;
    });

    const { main } = await import('../packages/issuer-api/src/seed.js');

    await expect(main()).rejects.toThrow(
      /refusing to seed predictable demo passwords in production/,
    );

    expect(migrateCalls).toEqual([]);
    expect(dbDeleteCalls).toEqual([]);

    migrateSpy.mockRestore();
    dbDeleteSpy.mockRestore();
  });
});
