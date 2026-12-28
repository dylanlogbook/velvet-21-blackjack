import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const AAD = Buffer.from('velvet21:qoder-seat:v1', 'utf8');
const KEY_BYTES = 32;
const IV_BYTES = 12;
const MAX_LOCKED_FILE_BYTES = 256 * 1024;
const IS_WINDOWS = process.platform === 'win32';

export const DEFAULT_LOCKED_PATH = fileURLToPath(
  new URL('../seats/qoder/qoder-seat.locked', import.meta.url),
);

export function vaultDir() {
  if (process.env.QODER_VAULT_DIR) return path.resolve(process.env.QODER_VAULT_DIR);
  const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  return path.join(localAppData, 'QoderBlackjackVault');
}

export function vaultKeyFile() {
  return path.join(vaultDir(), 'qoder-seat.key');
}

function envKey() {
  const raw = process.env.QODER_SEAT_KEY;
  if (!raw) return null;
  let key;
  try {
    key = Buffer.from(raw.trim(), 'base64');
  } catch {
    throw new Error('QODER_SEAT_KEY bukan base64 yang valid.');
  }
  if (key.length !== KEY_BYTES) {
    throw new Error('QODER_SEAT_KEY harus berisi tepat 32 byte (base64).');
  }
  return key;
}

function runPowerShell(script, extraEnv) {
  const result = spawnSync(
    'powershell.exe',
    ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script],
    {
      env: { ...process.env, ...extraEnv },
      encoding: 'utf8',
      windowsHide: true,
      timeout: 20000,
      maxBuffer: 1024 * 1024,
    },
  );
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error('Operasi vault Windows gagal.');
  }
  return result.stdout || '';
}

function dpapiProtect(key, keyFile) {
  fs.mkdirSync(path.dirname(keyFile), { recursive: true, mode: 0o700 });
  const script = [
    "$ErrorActionPreference='Stop'",
    'Add-Type -AssemblyName System.Security',
    '$raw=[Convert]::FromBase64String($env:QODER_KEY_B64)',
    '$sealed=[System.Security.Cryptography.ProtectedData]::Protect($raw,$null,[System.Security.Cryptography.DataProtectionScope]::CurrentUser)',
    '[System.IO.File]::WriteAllBytes($env:QODER_KEY_FILE,$sealed)',
  ].join('; ');
  runPowerShell(script, {
    QODER_KEY_B64: key.toString('base64'),
    QODER_KEY_FILE: keyFile,
  });
}

function dpapiUnprotect(keyFile) {
  const script = [
    "$ErrorActionPreference='Stop'",
    'Add-Type -AssemblyName System.Security',
    '$sealed=[System.IO.File]::ReadAllBytes($env:QODER_KEY_FILE)',
    '$raw=[System.Security.Cryptography.ProtectedData]::Unprotect($sealed,$null,[System.Security.Cryptography.DataProtectionScope]::CurrentUser)',
    '[Convert]::ToBase64String($raw)',
  ].join('; ');
  const stdout = runPowerShell(script, { QODER_KEY_FILE: keyFile });
  const lines = stdout.trim().split(/\r?\n/).filter(Boolean);
  const key = Buffer.from(lines[lines.length - 1] || '', 'base64');
  if (key.length !== KEY_BYTES) {
    throw new Error('Kunci vault Windows tidak valid.');
  }
  return key;
}

function hideOnWindows(target) {
  if (!IS_WINDOWS) return;
  try {
    spawnSync('attrib', ['+h', target], { windowsHide: true, timeout: 5000 });
  } catch {
    // Atribut hidden bersifat tambahan; DPAPI tetap menjadi lapisan utama.
  }
}

/**
 * Membuat kunci lokal baru (disimpan di luar folder proyek, disegel DPAPI)
 * atau memakai QODER_SEAT_KEY bila disediakan.
 */
export function createOrLoadKey({ createIfMissing = false, forceNew = false } = {}) {
  const fromEnv = envKey();
  if (fromEnv) return fromEnv;

  if (!IS_WINDOWS) {
    throw new Error('Vault lokal membutuhkan Windows DPAPI. Set QODER_SEAT_KEY (base64, 32 byte) untuk platform ini.');
  }

  const keyFile = vaultKeyFile();
  if (!forceNew && fs.existsSync(keyFile)) {
    return dpapiUnprotect(keyFile);
  }
  if (!createIfMissing) {
    throw new Error(
      `Kunci lokal Seat Qoder tidak ditemukan di vault (${vaultDir()}). `
      + 'Seat terkunci hanya bisa dibuka di mesin/akun Windows yang sama, atau dengan QODER_SEAT_KEY yang cocok.',
    );
  }

  const key = crypto.randomBytes(KEY_BYTES);
  try {
    dpapiProtect(key, keyFile);
    try {
      fs.chmodSync(keyFile, 0o600);
    } catch {
      // ACL profil pengguna sudah membatasi file ini.
    }
    hideOnWindows(vaultDir());
    hideOnWindows(keyFile);
  } catch (error) {
    key.fill(0);
    throw error;
  }
  return key;
}

export function encryptSource(source, key) {
  if (typeof source !== 'string' || source.trim().length === 0) {
    throw new Error('Sumber algoritma kosong.');
  }
  if (!Buffer.isBuffer(key) || key.length !== KEY_BYTES) {
    throw new Error('Kunci enkripsi harus 32 byte.');
  }
  const iv = crypto.randomBytes(IV_BYTES);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv, { authTagLength: 16 });
  cipher.setAAD(AAD);
  const ciphertext = Buffer.concat([cipher.update(source, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return {
    format: 'qoder-seat.locked',
    v: 1,
    alg: 'aes-256-gcm',
    iv: iv.toString('base64'),
    tag: tag.toString('base64'),
    ct: ciphertext.toString('base64'),
  };
}

export function decryptBlob(blob, key) {
  if (!blob || typeof blob !== 'object') {
    throw new Error('Format seat terkunci tidak dikenali.');
  }
  if (blob.format !== 'qoder-seat.locked' || blob.v !== 1 || blob.alg !== 'aes-256-gcm') {
    throw new Error('Versi seat terkunci tidak didukung.');
  }
  if (typeof blob.iv !== 'string' || typeof blob.tag !== 'string' || typeof blob.ct !== 'string') {
    throw new Error('Berkas seat terkunci rusak.');
  }
  let iv;
  let tag;
  let ciphertext;
  try {
    iv = Buffer.from(blob.iv, 'base64');
    tag = Buffer.from(blob.tag, 'base64');
    ciphertext = Buffer.from(blob.ct, 'base64');
  } catch {
    throw new Error('Berkas seat terkunci rusak.');
  }
  if (iv.length !== IV_BYTES || tag.length !== 16) {
    throw new Error('Berkas seat terkunci rusak.');
  }
  try {
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv, { authTagLength: 16 });
    decipher.setAAD(AAD);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
  } catch {
    throw new Error('Seat terkunci gagal dibuka: kunci tidak cocok atau berkas telah diubah.');
  }
}

function cleanLabel(value, fallback) {
  if (typeof value !== 'string') return fallback;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 40) return fallback;
  return trimmed;
}

function buildDispatch(context, api) {
  context.__qapi = api;
  try {
    const setup = new vm.Script(
      `globalThis.__qdispatch = (function (api) {
        'use strict';
        return function (method, argJson) {
          var fn = api[method];
          if (typeof fn !== 'function') throw new Error('method');
          var arg = JSON.parse(argJson);
          var out = fn(arg);
          return JSON.stringify(out === undefined ? null : out);
        };
      })(__qapi); delete globalThis.__qapi;`,
      { filename: 'qoder-seat.dispatch' },
    );
    setup.runInContext(context, { timeout: 2000 });
  } catch {
    throw new Error('Seat Qoder terkunci gagal diinisialisasi.');
  }
}

function makeInvoker(context) {
  return function invoke(method, argument) {
    const argJson = JSON.stringify(argument);
    const expression = `__qdispatch(${JSON.stringify(method)}, ${JSON.stringify(argJson)})`;
    let raw;
    try {
      raw = vm.runInContext(expression, context, { timeout: 500 });
    } catch {
      throw new Error('Mesin Qoder gagal mengambil keputusan.');
    }
    try {
      return JSON.parse(raw);
    } catch {
      throw new Error('Mesin Qoder mengembalikan data yang tidak valid.');
    }
  };
}

function evaluateSeatSource(source) {
  const context = vm.createContext({}, {
    name: 'qoder-seat',
    codeGeneration: { strings: true, wasm: false },
  });
  let api;
  try {
    const script = new vm.Script(source, { filename: 'qoder-seat.locked' });
    api = script.runInContext(context, { timeout: 2000 });
  } catch {
    throw new Error('Seat Qoder terkunci gagal dijalankan.');
  }
  if (!api || typeof api !== 'object' || typeof api.decideBet !== 'function' || typeof api.decideAction !== 'function') {
    throw new Error('Seat Qoder terkunci tidak mengekspor antarmuka yang valid.');
  }
  buildDispatch(context, api);
  const invoke = makeInvoker(context);
  return {
    name: cleanLabel(api.name, 'Qoder'),
    engine: cleanLabel(api.engine, 'Q-EDGE'),
    locked: true,
    decideBet(contextArg) {
      return invoke('decideBet', contextArg);
    },
    decideAction(contextArg) {
      return invoke('decideAction', contextArg);
    },
  };
}

function resolveLockedPath(explicitPath) {
  const candidates = explicitPath
    ? [explicitPath]
    : [DEFAULT_LOCKED_PATH, path.resolve(process.cwd(), 'seats', 'qoder', 'qoder-seat.locked')];
  for (const candidate of candidates) {
    try {
      if (fs.statSync(candidate).isFile()) return candidate;
    } catch {
      // coba kandidat berikutnya (mis. layout bundle Vercel)
    }
  }
  return candidates[0];
}

/**
 * Memuat, mendekripsi, dan menginstansiasi Seat Qoder dari berkas .locked.
 * Kunci hanya hidup di memori selama proses dekripsi.
 */
export function loadQoderSeat(options = {}) {
  const lockedPath = resolveLockedPath(options.lockedPath);
  let stat;
  try {
    stat = fs.statSync(lockedPath);
  } catch {
    throw new Error(`Berkas Seat Qoder terkunci tidak ditemukan: ${path.relative(process.cwd(), lockedPath) || lockedPath}`);
  }
  if (stat.size > MAX_LOCKED_FILE_BYTES) {
    throw new Error('Berkas Seat Qoder terkunci terlalu besar.');
  }

  let blob;
  try {
    blob = JSON.parse(fs.readFileSync(lockedPath, 'utf8'));
  } catch {
    throw new Error('Berkas Seat Qoder terkunci tidak dapat dibaca.');
  }

  const key = createOrLoadKey({ createIfMissing: false });
  let source = null;
  try {
    source = decryptBlob(blob, key);
  } finally {
    key.fill(0);
  }
  try {
    return evaluateSeatSource(source);
  } finally {
    source = null;
  }
}

/**
 * Membungkus sumber polos menjadi berkas terkunci. Dipakai oleh tools/seal-seat.mjs.
 */
export function sealSeatSource(source, options = {}) {
  const outPath = options.outPath || DEFAULT_LOCKED_PATH;
  const key = options.key || createOrLoadKey({
    createIfMissing: true,
    forceNew: Boolean(options.forceNewKey),
  });

  // Validasi sumber di sandbox sebelum ditulis; jangan pernah menyimpan plaintext.
  evaluateSeatSource(source);

  const blob = encryptSource(source, key);
  if (!options.key && !process.env.QODER_SEAT_KEY) key.fill(0);
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, `${JSON.stringify(blob, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
  return { outPath, bytes: fs.statSync(outPath).size, format: blob.format };
}

export const SEAT_LOCK_META = Object.freeze({
  format: 'qoder-seat.locked',
  version: 1,
  cipher: 'aes-256-gcm',
  keyWrap: 'windows-dpapi-current-user',
});
