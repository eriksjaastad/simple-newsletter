#!/usr/bin/env node
// Send a newsletter to the site's confirmed list; a dry run unless --send. See --help.
import { sendMain } from '../src/cli.js';

process.exitCode = await sendMain(process.argv.slice(2), process.env);
