'use strict';

const { execFileSync } = require('node:child_process');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const pkg = require('../package.json');
const lock = require('../package-lock.json');

test('npm pack includes a CycloneDX inventory for the release and locked runtime dependencies', () => {
  const cwd = path.resolve(__dirname, '..');
  const [pack] = JSON.parse(execFileSync('npm', [
    'pack', '--dry-run', '--json', '--offline', '--foreground-scripts=false',
  ], { cwd, encoding: 'utf8' }));
  const file = 'sbom-mcp.cdx.json';
  const bytes = readFileSync(path.join(cwd, file));
  expect(pack.files).toContainEqual(expect.objectContaining({ path: file, size: bytes.length }));

  const bom = JSON.parse(bytes);
  expect(bom.bomFormat).toBe('CycloneDX');
  const root = bom.metadata.component;
  expect(root).toMatchObject({
    name: pkg.name, version: pkg.version, type: 'application',
    'bom-ref': pkg.name + '@' + pkg.version,
  });
  const refs = new Set(bom.components.map(component => component['bom-ref']));
  const direct = bom.dependencies.find(edge => edge.ref === root['bom-ref']);
  for (const name of Object.keys(pkg.dependencies)) {
    const version = lock.packages['node_modules/' + name].version;
    const component = bom.components.find(c => c.name === name && c.version === version);
    expect(direct.dependsOn).toContain(component['bom-ref']);
  }
  expect(bom.components.some(c => c.name === 'jest')).toBe(false);
  for (const edge of bom.dependencies) {
    for (const ref of edge.dependsOn) expect(refs.has(ref)).toBe(true);
  }
}, 30000);
