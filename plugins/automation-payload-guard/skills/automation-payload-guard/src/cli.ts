#!/usr/bin/env node
import { runCli } from "./run-cli.js";

// Anything unexpected must leave a non-zero exit code, or the workflow step turns green.
process.exitCode = 1;
process.exitCode = await runCli(process.argv.slice(2), {
  out: (text) => process.stdout.write(`${text}\n`),
  err: (text) => process.stderr.write(`${text}\n`),
});
