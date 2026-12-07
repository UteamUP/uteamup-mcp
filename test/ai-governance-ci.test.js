'use strict';

const fs = require('fs');
const path = require('path');

const repositoryRoot = path.resolve(__dirname, '..');

const readRepositoryFile = relativePath =>
  fs.readFileSync(path.join(repositoryRoot, relativePath), 'utf8');

const findNamedStep = (workflow, name) => {
  const lines = workflow.split('\n');
  const startIndex = lines.findIndex(line => line.trim() === `- name: ${name}`);
  if (startIndex < 0) return null;

  const indentation = lines[startIndex].search(/\S/);
  let endIndex = lines.length;

  for (let index = startIndex + 1; index < lines.length; index += 1) {
    const line = lines[index];
    if (!line.trim()) continue;

    const lineIndentation = line.search(/\S/);
    if (lineIndentation < indentation
      || (lineIndentation === indentation && line.trim().startsWith('- '))) {
      endIndex = index;
      break;
    }
  }

  return lines.slice(startIndex, endIndex).join('\n');
};

describe('MCP AI governance CI contracts', () => {
  const packageJson = JSON.parse(readRepositoryFile('package.json'));
  const workflow = readRepositoryFile('.github/workflows/ci.yml');

  test('provides a focused governance command for both governance contracts', () => {
    const governanceCommand = packageJson.scripts['test:ai-governance'];

    expect(governanceCommand).toContain('ai-governance-boundary.test.js');
    expect(governanceCommand).toContain('ai-governance-ci.test.js');
    expect(governanceCommand).toContain('--runInBand');
  });

  test('lints the complete MCP implementation recursively', () => {
    expect(packageJson.scripts.lint).toMatch(/\beslint\b/);
    expect(packageJson.scripts.lint).toMatch(/(?:^|\s)index\.js(?:\s|$)/);
    expect(packageJson.scripts.lint).toMatch(/(?:^|\s)lib\/(?:\s|$)/);
    expect(packageJson.scripts.lint).toMatch(/(?:^|\s)test\/(?:\s|$)/);
  });

  test('keeps the transitive YAML parser above the patched security floor', () => {
    // The floor is the intent, not a particular override shape: either the
    // range-pin that patched 3.x or a blanket js-yaml override whose minimum
    // version is at or above the patched 3.15.0 satisfies it.
    const overrides = packageJson.overrides ?? {};
    const rangePin = overrides['js-yaml@<3.15.0'];
    const blanket = overrides['js-yaml'];
    const minVersion = (range) => {
      const match = /^[\^~>=]*\s*(\d+)\.(\d+)\.(\d+)/.exec(range ?? '');
      return match ? match.slice(1, 4).map(Number) : null;
    };
    const atOrAboveFloor = (v) => v && (v[0] > 3 || (v[0] === 3 && (v[1] > 15 || (v[1] === 15 && v[2] >= 0))));

    const verdict = rangePin === '3.15.0' || atOrAboveFloor(minVersion(blanket))
      ? 'floor-ok'
      : `floor-violated: js-yaml override must keep the parser at or above 3.15.0; overrides=${JSON.stringify(overrides)}`;
    expect(verdict).toBe('floor-ok');
  });

  test('keeps every transitive minimatch above the patched security floor', () => {
    // GHSA-g3hv-75wg-m249 (globparts DoS) and GHSA-c859-jr93-m5j4 (escape
    // mismatch) are only patched in 11.0.8+. glob 13/10 and test-exclude
    // declare ^10/^9 ranges, so a blanket override is the only way to keep
    // Jest 30 on a patched matcher without downgrading Jest (UTE-3225).
    const overrides = packageJson.overrides ?? {};
    const minVersion = (range) => {
      const match = /^[\^~>=]*\s*(\d+)\.(\d+)\.(\d+)/.exec(range ?? '');
      return match ? match.slice(1, 4).map(Number) : null;
    };
    const atOrAboveFloor = (v) => v && (v[0] > 11 || (v[0] === 11 && (v[1] > 0 || v[2] >= 8)));

    const overrideFloor = atOrAboveFloor(minVersion(overrides.minimatch))
      ? 'floor-ok'
      : `floor-violated: minimatch override must stay at or above 11.0.8; overrides=${JSON.stringify(overrides)}`;
    expect(overrideFloor).toBe('floor-ok');

    const lockfile = JSON.parse(readRepositoryFile('package-lock.json'));
    const vulnerable = Object.entries(lockfile.packages ?? {})
      .filter(([packagePath]) => /(^|\/)node_modules\/minimatch$/.test(packagePath))
      .filter(([, meta]) => !atOrAboveFloor(minVersion(meta.version)))
      .map(([packagePath, meta]) => `${packagePath}@${meta.version}`);
    expect(vulnerable).toEqual([]);
  });

  test('uses a tracked lockfile and reproducible CI install', () => {
    const ignoredPaths = readRepositoryFile('.gitignore')
      .split('\n')
      .map(line => line.trim())
      .filter(line => line && !line.startsWith('#'));

    expect(fs.existsSync(path.join(repositoryRoot, 'package-lock.json'))).toBe(true);
    expect(ignoredPaths).not.toContain('package-lock.json');
    expect(workflow).toContain("node-version: '22'");
    expect(workflow).toMatch(/^\s+- run: npm ci$/m);
    expect(workflow).not.toMatch(/^\s+- run: npm install$/m);
  });

  test('runs the AI governance boundary as a blocking CI step', () => {
    const governanceStep = findNamedStep(workflow, 'AI governance boundary');

    expect(governanceStep).not.toBeNull();
    expect(governanceStep).toContain('npm run test:ai-governance');
    expect(governanceStep).not.toContain('continue-on-error: true');
  });

  test('keeps lint blocking in CI', () => {
    const lintStep = findNamedStep(workflow, 'Lint');

    expect(lintStep).not.toBeNull();
    expect(lintStep).toContain('npm run lint');
    expect(lintStep).not.toContain('continue-on-error: true');
  });
});
