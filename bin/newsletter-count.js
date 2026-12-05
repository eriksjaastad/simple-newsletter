#!/usr/bin/env node
// Count newsletter contacts across sites' Resend keys for the daily job; exit 2 at the alert line. See --help.
import { countMain } from '../src/cli.js';

process.exitCode = await countMain(process.argv.slice(2), process.env);
