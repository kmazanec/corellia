import { describe, it, expect } from 'vitest';
import { classifyRisk, DEFAULT_SENSITIVITY } from '../../src/library/risk.js';
import type { SensitivityFact } from '../../src/contract/risk.js';

const highFact: SensitivityFact = { pattern: 'auth', reason: 'auth surface', risk: 'high' };
const medFact: SensitivityFact = { pattern: 'deploy', reason: 'deploy config', risk: 'medium' };
const lowFact: SensitivityFact = { pattern: 'readme', reason: 'docs only', risk: 'low' };

// ── No match → low ────────────────────────────────────────────────────────

describe('classifyRisk — no match', () => {
  it('returns low when paths is empty', () => {
    expect(classifyRisk([], [highFact])).toBe('low');
  });

  it('returns low when facts is empty', () => {
    expect(classifyRisk(['src/auth/login.ts'], [])).toBe('low');
  });

  it('returns low when no path intersects any fact pattern', () => {
    expect(classifyRisk(['src/components/button.ts'], [highFact, medFact])).toBe('low');
  });
});

// ── Single match ──────────────────────────────────────────────────────────

describe('classifyRisk — single match', () => {
  it('returns high when a path starts with the high-risk pattern', () => {
    expect(classifyRisk(['auth/session.ts'], [highFact])).toBe('high');
  });

  it('returns high when a path has the pattern as a segment', () => {
    expect(classifyRisk(['src/auth/session.ts'], [highFact])).toBe('high');
  });

  it('returns medium when a path matches a medium fact', () => {
    expect(classifyRisk(['deploy/prod.yml'], [medFact])).toBe('medium');
  });

  it('returns low when a path matches a low fact', () => {
    expect(classifyRisk(['readme.md'], [lowFact])).toBe('low');
  });
});

// ── Multi-match: highest wins ─────────────────────────────────────────────

describe('classifyRisk — multi-match takes highest', () => {
  it('returns high when one path is high-risk and another is medium', () => {
    const paths = ['deploy/config.yml', 'src/auth/login.ts'];
    expect(classifyRisk(paths, [highFact, medFact])).toBe('high');
  });

  it('returns medium when only medium and low facts match', () => {
    const paths = ['deploy/config.yml', 'readme.md'];
    expect(classifyRisk(paths, [medFact, lowFact])).toBe('medium');
  });

  it('returns high as soon as any path matches a high-risk fact (short-circuit)', () => {
    // Multiple paths, last one matches high — still returns high
    const paths = ['src/utils.ts', 'src/helpers.ts', 'src/auth/tokens.ts'];
    expect(classifyRisk(paths, [highFact, medFact])).toBe('high');
  });
});

// ── Segments and words ────────────────────────────────────────────────────

describe('classifyRisk — matches segments and filename words', () => {
  it('matches a leading segment', () => {
    expect(classifyRisk(['auth/index.ts'], [highFact])).toBe('high');
  });

  it('matches a word within a segment', () => {
    expect(classifyRisk(['src/features/auth-service/index.ts'], [highFact])).toBe('high');
  });

  it.each(['src/UserAuth.ts', 'src/authService.ts', 'src/auth_guard.py', 'lib/auth0.ts', 'src/HTTPAuth/index.ts'])(
    'matches the word in %s',
    (path) => {
      expect(classifyRisk([path], [highFact])).toBe('high');
    },
  );

  it.each(['src/author/profile.ts', 'src/library/types/author.ts', 'docs/authoring.md', 'src/coauthors.ts'])(
    'does not match part of a longer word in %s',
    (path) => {
      expect(classifyRisk([path], [highFact])).toBe('low');
    },
  );

  it('matches a slashed pattern on whole consecutive segments at any depth', () => {
    const facts: SensitivityFact[] = [{ pattern: 'src/auth/**', reason: 'auth surface', risk: 'high' }];
    expect(classifyRisk(['src/auth/login.ts'], facts)).toBe('high');
    expect(classifyRisk(['packages/api/src/auth/'], facts)).toBe('high');
    expect(classifyRisk(['src/author/login.ts'], facts)).toBe('low');
    expect(classifyRisk(['src/web/auth/login.ts'], facts)).toBe('low');
  });

  it('does not match when pattern is not in path at all', () => {
    expect(classifyRisk(['src/features/authorization.ts'.replace('auth', 'NOTAUTH')], [highFact])).toBe('low');
  });
});

// ── DEFAULT_SENSITIVITY covers expected patterns ──────────────────────────

describe('DEFAULT_SENSITIVITY', () => {
  it('classifies .env paths as high', () => {
    expect(classifyRisk(['.env.production'], DEFAULT_SENSITIVITY)).toBe('high');
  });

  it('classifies auth paths as high', () => {
    expect(classifyRisk(['src/auth/guard.ts'], DEFAULT_SENSITIVITY)).toBe('high');
  });

  it('classifies migration paths as high', () => {
    expect(classifyRisk(['db/migrations/001_add_users.sql'], DEFAULT_SENSITIVITY)).toBe('high');
  });

  it('classifies secret paths as high', () => {
    expect(classifyRisk(['config/secrets.json'], DEFAULT_SENSITIVITY)).toBe('high');
  });

  it('classifies deploy paths as medium', () => {
    expect(classifyRisk(['deploy/staging.yml'], DEFAULT_SENSITIVITY)).toBe('medium');
  });

  it('classifies .github/ paths as medium', () => {
    expect(classifyRisk(['.github/workflows/ci.yml'], DEFAULT_SENSITIVITY)).toBe('medium');
  });

  it.each([
    'src/oauth/callback.ts',
    'src/authorization/policy.ts',
    'lib/authenticate.py',
    'config/apiKey.ts',
    'certs/server.key',
    'src/api-keys.ts',
    'aws/credentials',
    'config/.env',
  ])('classifies %s as high', (path) => {
    expect(classifyRisk([path], DEFAULT_SENSITIVITY)).toBe('high');
  });

  it('classifies deployment paths as medium', () => {
    expect(classifyRisk(['k8s/deployment.yaml'], DEFAULT_SENSITIVITY)).toBe('medium');
  });

  it.each([
    'src/author/bio.ts',
    'src/keyboard/shortcuts.ts',
    'src/monkey.ts',
    'src/environment.ts',
    'src/secretary/inbox.ts',
  ])('classifies %s as low: the sensitive word is part of another word', (path) => {
    expect(classifyRisk([path], DEFAULT_SENSITIVITY)).toBe('low');
  });

  it('classifies unrelated paths as low', () => {
    expect(classifyRisk(['src/components/button.tsx'], DEFAULT_SENSITIVITY)).toBe('low');
  });
});
