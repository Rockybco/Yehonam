# Dependency vulnerability audit

## Original reports

The standalone dashboard prototype reported two npm audit entries:

| Package | Severity | Advisory / range | Effect |
|---|---|---|---|
| `esbuild` | Moderate | GHSA-67mh-4wv8-2f99, `<=0.24.2` | Development server could be abused to read responses from other sites. Transitive via Vite. |
| `vite` | High | Multiple Vite advisories in `<=6.4.3` | Affected the prototype's Vite 5 development/build tooling. |

`npm audit` suggested `vite@8.4.0` as a fix and flagged it as a major upgrade.
`npm audit fix --force` was not run.

The existing storefront repository before integration had **0** npm audit
vulnerabilities.

## Chosen resolution

- Upgraded the dashboard tooling to `vite@^7.3.8` and
  `@vitejs/plugin-react@^5.2.0`.
- Vite 7 is outside the reported `<=6.4.3` advisory range and supports the
  plugin version chosen here.
- Added `engines.node >=20.19.0`; Vite 7 requires Node `^20.19.0 || >=22.12.0`.
- Kept React at 18.x to preserve the prototype's API surface.
- Kept Supabase JS in runtime dependencies because serverless functions import
  it; React/lucide/TypeScript/Vite are build-only dependencies.
- Changed Vercel `installCommand` from `npm install --omit=dev` to `npm install`
  so the isolated admin build can run during deployment.

After `npm install`, `npm audit` reports **0 vulnerabilities** across 105
packages.

## Breaking-change notes

- Moving from Vite 5 to Vite 7 drops Node 18 support. Vercel must use Node
  20.19+ or 22.12+.
- Vite 8 would be a larger migration: `@vitejs/plugin-react` 6.x adds peer
  requirements such as `oxc-transform-react`, `@rolldown/plugin-babel` and
  `babel-plugin-react-compiler`. It was not necessary to clear the advisories.
- The esbuild warning about install scripts is informational from the current npm
  environment; the audit result is clean and no `approve-scripts` change was
  needed for the build.
