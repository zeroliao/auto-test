#!/usr/bin/env node
import { executeCommand, formatCliError } from './commands.js';

try { process.exitCode = await executeCommand(process.argv.slice(2)); }
catch (error) { process.stderr.write(formatCliError(error)); process.exitCode = 2; }
