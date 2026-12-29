import { testCommand } from './run.js';

testCommand('parses the corpus in test/corpus as expected', ['script/test-native', 'test'], 300_000);
