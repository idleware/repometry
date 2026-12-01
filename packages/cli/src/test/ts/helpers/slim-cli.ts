import { runCli } from '@repometry/cli/internal/cli';

// The CLI package alone: the test workspace links the distributions next to it, so the bin would find one.
await runCli({ name: 'cli' });
