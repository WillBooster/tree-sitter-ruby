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
