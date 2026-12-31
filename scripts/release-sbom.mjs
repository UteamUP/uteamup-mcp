import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';

const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
const bom = JSON.parse(execFileSync(process.execPath, [
  process.env.npm_execpath, 'sbom', '--offline', '--package-lock-only',
  '--omit=dev', '--sbom-type=application', '--sbom-format=cyclonedx',
], { encoding: 'utf8' }));

// npm 11 uses the checkout directory for the root display name, even when
// the package URL and dependency graph already identify the scoped package.
const root = bom.metadata.component;
if (root.version !== pkg.version || root['bom-ref'] !== pkg.name + '@' + pkg.version) {
  throw new Error('The SBOM root does not match the release package');
}
root.name = pkg.name;
writeFileSync('sbom-mcp.cdx.json', JSON.stringify(bom, null, 2) + '\n');
