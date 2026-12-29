import { testCommand } from './run.js';

testCommand(
  'fails to parse exactly the real-world Ruby files in script/known-failures.txt',
  ['script/parse-examples', '--check', '--test-cache'],
  1_800_000
);
