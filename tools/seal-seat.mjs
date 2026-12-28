#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import process from 'node:process';

import {
  DEFAULT_LOCKED_PATH,
  createOrLoadKey,
  sealSeatSource,
  vaultDir,
} from '../src/seat-vault.js';

function parseArgs(argv) {
  const args = { inPath: null, outPath: DEFAULT_LOCKED_PATH, initKey: false, force: false, forceNewKey: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--in') args.inPath = argv[++i];
    else if (arg === '--out') args.outPath = path.resolve(argv[++i]);
    else if (arg === '--init-key') args.initKey = true;
    else if (arg === '--force') args.force = true;
    else if (arg === '--force-new-key') {
      args.initKey = true;
      args.forceNewKey = true;
      args.force = true;
    } else if (arg === '--help' || arg === '-h') {
      console.log('Pemakaian: node tools/seal-seat.mjs [--in source.js | < stdin] [--out seats/qoder/qoder-seat.locked] [--init-key] [--force]');
      process.exit(0);
    } else {
      console.error(`Argumen tidak dikenal: ${arg}`);
      process.exit(2);
    }
  }
  return args;
}

const args = parseArgs(process.argv.slice(2));

if (fs.existsSync(args.outPath) && !args.force) {
  console.error('Berkas tujuan sudah ada. Gunakan --force untuk menimpa Seat Qoder terkunci.');
  process.exit(1);
}

let source;
try {
  source = args.inPath ? fs.readFileSync(args.inPath, 'utf8') : fs.readFileSync(0, 'utf8');
} catch {
  console.error('Sumber algoritma tidak dapat dibaca. Berikan --in <file> atau pipa lewat stdin.');
  process.exit(1);
}
if (!source.trim()) {
  console.error('Sumber algoritma kosong.');
  process.exit(1);
}

try {
  new vm.Script(source, { filename: 'qoder-seat.source.js' });
} catch (error) {
  console.error(`Sintaks algoritma tidak valid: ${error.message}`);
  process.exit(1);
}

let key;
try {
  key = createOrLoadKey({ createIfMissing: args.initKey, forceNew: args.forceNewKey });
} catch (error) {
  console.error(error.message);
  process.exit(1);
}

try {
  const result = sealSeatSource(source, { outPath: args.outPath, key });
  console.log(`Seat terkunci ditulis: ${path.relative(process.cwd(), result.outPath)} (${result.bytes} byte, ${result.format}).`);
  if (!process.env.QODER_SEAT_KEY) {
    console.log(`Kunci lokal tersegel DPAPI di vault pengguna: ${vaultDir()}`);
  }
  console.log('Plaintext tidak disimpan di folder proyek.');
} catch (error) {
  console.error(`Gagal menyegel seat: ${error.message}`);
  process.exitCode = 1;
} finally {
  key.fill(0);
  source = '';
}
