import { execFile, execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import path from 'node:path';
import { promisify } from 'node:util';

// @ts-expect-error The package does not provide TypeScript declarations.
import { analyzeCommits } from '@semantic-release/commit-analyzer';
// @ts-expect-error The package does not provide TypeScript declarations.
import { generateNotes } from '@semantic-release/release-notes-generator';
import { expect, test } from 'vitest';

import releaseConfig from '../../.releaserc.json';

test('release plugins analyze commits and generate notes', async () => {
  const analyzer = releaseConfig.plugins.find(([name]) => name === '@semantic-release/commit-analyzer');
  const generator = releaseConfig.plugins.find(([name]) => name === '@semantic-release/release-notes-generator');
  if (!analyzer || !generator) throw new Error('Release plugins are missing');
  const context = {
    commits: [{ message: 'feat: add a release verification example', hash: '1234567890abcdef' }],
    cwd: process.cwd(),
    logger: { log: () => {} },
    lastRelease: { gitTag: 'v1.0.0', version: '1.0.0' },
    nextRelease: { gitTag: 'v1.1.0', version: '1.1.0' },
    options: { repositoryUrl: 'https://github.com/WillBooster/tree-sitter-ruby.git' },
  };
  expect(await analyzeCommits(analyzer[1], context)).toBe('minor');
  expect(await generateNotes(generator[1], context)).toContain('add a release verification example');
});

test('npm release preparation versions and packs a package', async () => {
  const root = path.resolve('.tmp');
  await mkdir(root, { recursive: true });
  const cwd = await mkdtemp(path.join(root, 'release-'));
  try {
    await writeFile(path.join(cwd, 'package.json'), JSON.stringify({ name: 'release-fixture', version: '1.0.0' }));
    const require = createRequire(import.meta.resolve('@willbooster/wb/release-plugin'));
    const { prepare } = await import(require.resolve('@semantic-release/npm'));
    await prepare(
      { npmPublish: false, tarballDir: 'dist' },
      {
        cwd,
        env: process.env,
        stdout: process.stdout,
        stderr: process.stderr,
        nextRelease: { version: '1.1.0' },
        logger: { log: () => {} },
      }
    );
    expect(JSON.parse(await readFile(path.join(cwd, 'package.json'), 'utf8')).version).toBe('1.1.0');
    const tarball = await readFile(path.join(cwd, 'dist', 'release-fixture-1.1.0.tgz'));
    expect(tarball.length).toBeGreaterThan(0);
    const output = execFileSync('npm', ['publish', '--dry-run', '--registry', 'http://127.0.0.1:1'], {
      cwd,
      encoding: 'utf8',
      env: { ...process.env, npm_config_userconfig: path.join(cwd, 'npmrc'), npm_config_offline: 'true' },
    });
    expect(output).toContain('release-fixture@1.1.0');
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});

test('npm publishes a fixture to a local registry', async () => {
  const root = path.resolve('.tmp');
  await mkdir(root, { recursive: true });
  const cwd = await mkdtemp(path.join(root, 'publish-'));
  let uploaded = '';
  const server = createServer((request, response) => {
    request.setEncoding('utf8');
    request.on('data', (chunk: string) => {
      uploaded += chunk;
    });
    request.on('end', () => {
      response.writeHead(201, { 'content-type': 'application/json' });
      response.end('{}');
    });
  });
  try {
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Registry did not start');
    const registry = `http://127.0.0.1:${address.port}`;
    await writeFile(path.join(cwd, 'package.json'), JSON.stringify({ name: 'release-fixture', version: '1.0.0' }));
    await writeFile(path.join(cwd, 'npmrc'), `//127.0.0.1:${address.port}/:_authToken=fixture\n`);
    await promisify(execFile)('npm', ['publish', '--registry', registry], {
      cwd,
      env: { ...process.env, npm_config_userconfig: path.join(cwd, 'npmrc') },
    });
    expect(JSON.parse(uploaded).versions['1.0.0'].name).toBe('release-fixture');
  } finally {
    server.close();
    await rm(cwd, { recursive: true, force: true });
  }
});
