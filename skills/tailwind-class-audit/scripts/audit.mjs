#!/usr/bin/env node
// dead-classes, conflicts and design-system in one process: the CSS and the sources are read once. Same flags as each
// script; with --json, one array whose findings carry their `check`. Exit code: 1 when any of them found something.
// Usage: node audit.mjs [--css <compiled.css>] [--input <entry.css>] [--prefix <p|none>] [--include a,b]
//                       [--exclude a,b] [--root <dir>] [--changed <base>] [--from-v3] [--fix] [--json]
//                       [--format github]
import { finish, loadConfig } from "./config.mjs";
import * as conflicts from "./conflicts.mjs";
import * as deadClasses from "./dead-classes.mjs";
import * as designSystem from "./design-system.mjs";

const cfg = loadConfig();
finish(cfg, [await deadClasses.check(cfg), await conflicts.check(cfg), await designSystem.check(cfg)]);
