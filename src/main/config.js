// Einstellungen der App (userData/config.json)
import { app } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { CONFIG_DEFAULTS, normalizeConfig, applyConfigPatch } from './config-logic.js';

let cache = null;

function file() {
  return path.join(app.getPath('userData'), 'config.json');
}

function cloneConfig(cfg) {
  return { ...cfg, closedNotebooks: [...(cfg.closedNotebooks || [])] };
}

export function getConfig() {
  if (cache) return cloneConfig(cache);
  try {
    cache = normalizeConfig(JSON.parse(fs.readFileSync(file(), 'utf8')));
  } catch {
    cache = normalizeConfig(CONFIG_DEFAULTS);
  }
  return cloneConfig(cache);
}

export function setConfig(patch) {
  const next = applyConfigPatch(getConfig(), patch);
  fs.mkdirSync(path.dirname(file()), { recursive: true });
  fs.writeFileSync(file(), JSON.stringify(next, null, 2));
  cache = next;
  return cloneConfig(cache);
}
