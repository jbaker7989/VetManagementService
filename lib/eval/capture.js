// #40: where `--record` may write, and how. Default captures go to a fresh run directory under eval/captures, so
// runs (including parallel ones) never meet. Reference directories (eval/recordings, eval/rx/recordings) are only
// writable with explicit overwrite. Paths are canonicalized; symlinked directories (other than system/checkout
// ancestors) and symlinked targets are refused; every file is published atomically (temp file + link/rename) so a
// failed or interrupted write never truncates an existing file. Content is sanitized before it touches disk.
import * as nodeFs from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { transcriptSchema } from './format.js';
import { redactDeep, envSecrets } from './redact.js';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
export const REFERENCE_DIRECTORIES = Object.freeze({ clinical: 'eval/recordings', rx: 'eval/rx/recordings' });
export const CAPTURE_DIRECTORY = 'eval/captures';
export const MAX_CAPTURE_BYTES = 1024 * 1024;

export class CaptureError extends Error {
  constructor(code) { super(`Eval capture refused: ${code}`); this.name = 'CaptureError'; this.code = code; }
}

const ID = /^[a-z0-9][a-z0-9-]{0,99}$/;
export function validateCaptureId(id) {
  if (typeof id !== 'string' || !ID.test(id)) throw new CaptureError('invalid_id');
  return id;
}

const rxCaptureSchema = z.object({ source: z.enum(['live', 'synthetic']), response: z.unknown() }).strict();
// Shape-preserving sanitizer: the result still satisfies the strict replay schema.
export function sanitizeTranscript(transcript, { secrets = envSecrets() } = {}) {
  let clean;
  try { clean = transcriptSchema.parse(redactDeep(transcript, { secrets })); } catch { throw new CaptureError('invalid_transcript'); }
  return clean;
}
function sanitizeRx(capture, secrets) {
  try { return rxCaptureSchema.parse(redactDeep(capture, { secrets })); } catch { throw new CaptureError('invalid_transcript'); }
}

const inside = (child, parent) => child === parent || child.startsWith(parent.endsWith(path.sep) ? parent : parent + path.sep);
const isMissing = error => error?.code === 'ENOENT';

// Symlinks are tolerated only on the checkout root, the system temp directory, and their ancestors (for example
// macOS /var -> /private/var). Anything at or below an operator-, test- or attacker-controlled directory is refused.
function trustedSymlink(p, root) {
  return [path.resolve(root), path.resolve(os.tmpdir())].some(trusted => inside(trusted, p));
}
// Returns the deepest existing prefix; throws on an untrusted symlink or a non-directory component.
async function checkComponents(absolute, root, fs) {
  const { root: fsRoot } = path.parse(absolute);
  const parts = absolute.slice(fsRoot.length).split(path.sep).filter(Boolean);
  let current = fsRoot;
  let existing = fsRoot;
  for (const part of parts) {
    current = path.join(current, part);
    let stat;
    try { stat = await fs.lstat(current); } catch (error) { if (isMissing(error)) return { existing, missing: true }; throw new CaptureError('unreadable_directory'); }
    if (stat.isSymbolicLink()) {
      if (!trustedSymlink(current, root)) throw new CaptureError('symlink_refused');
      let target;
      try { target = await fs.stat(current); } catch { throw new CaptureError('unreadable_directory'); }
      if (!target.isDirectory()) throw new CaptureError('not_directory');
    } else if (!stat.isDirectory()) throw new CaptureError('not_directory');
    existing = current;
  }
  return { existing, missing: false };
}
async function canonicalIntended(absolute, root, fs) {
  const { existing } = await checkComponents(absolute, root, fs);
  const real = await fs.realpath(existing);
  return path.join(real, path.relative(existing, absolute));
}
async function canonicalReference(root, suite, fs) {
  const absolute = path.join(path.resolve(root), REFERENCE_DIRECTORIES[suite]);
  try { return await fs.realpath(absolute); } catch { return absolute; }
}
async function ensureDirectory(absolute, root, fs) {
  const { existing, missing } = await checkComponents(absolute, root, fs);
  if (missing) {
    let current = existing;
    for (const part of path.relative(existing, absolute).split(path.sep).filter(Boolean)) {
      current = path.join(current, part);
      try { await fs.mkdir(current); } catch (error) { if (error?.code !== 'EEXIST') throw new CaptureError('unwritable_directory'); }
    }
    await checkComponents(absolute, root, fs); // re-check after creation (a racing symlink is still refused)
  }
  return fs.realpath(absolute);
}

const runName = () => `${new Date().toISOString().replace(/[:.]/g, '-')}-${process.pid}-${randomBytes(4).toString('hex')}`;

export async function prepareCaptureTarget({ root = ROOT, directory, overwrite = false, suite = 'clinical', fs = nodeFs, secrets = envSecrets() } = {}) {
  if (!Object.hasOwn(REFERENCE_DIRECTORIES, suite)) throw new CaptureError('invalid_suite');
  const references = await Promise.all(Object.keys(REFERENCE_DIRECTORIES).map(s => canonicalReference(root, s, fs)));
  let kind;
  let target;
  if (directory !== undefined) {
    if (typeof directory !== 'string' || !directory || directory.includes('\0')) throw new CaptureError('invalid_directory');
    const absolute = path.resolve(directory);
    const intended = await canonicalIntended(absolute, root, fs);
    kind = references.some(reference => inside(intended, reference)) ? 'reference' : 'custom';
    if (kind === 'reference' && !overwrite) throw new CaptureError('reference_requires_overwrite');
    target = await ensureDirectory(absolute, root, fs);
    if (references.some(reference => inside(target, reference)) && !overwrite) throw new CaptureError('reference_requires_overwrite');
  } else if (overwrite) {
    kind = 'reference';
    target = await ensureDirectory(path.join(path.resolve(root), REFERENCE_DIRECTORIES[suite]), root, fs);
  } else {
    kind = 'capture';
    const base = await ensureDirectory(path.join(path.resolve(root), CAPTURE_DIRECTORY), root, fs);
    for (let attempt = 0; !target; attempt++) {
      const candidate = path.join(base, runName());
      try { await fs.mkdir(candidate); target = await fs.realpath(candidate); }
      catch (error) { if (error?.code !== 'EEXIST' || attempt >= 4) throw new CaptureError('unwritable_directory'); }
    }
  }
  // Pin the directory's identity now; every write re-proves it before and after each filesystem step.
  let pinned;
  try { pinned = await fs.lstat(target); } catch { throw new CaptureError('unwritable_directory'); }
  if (pinned.isSymbolicLink() || !pinned.isDirectory()) throw new CaptureError('symlink_refused');
  const pin = { root, directory: target, dev: pinned.dev, ino: pinned.ino };
  return Object.freeze({ kind, directory: target, overwrite: Boolean(overwrite), suite, write: (id, data) => writeCapture(pin, id, data, { overwrite, suite, fs, secrets }) });
}

// Node has no openat/linkat, so the directory cannot be held by descriptor. Instead every step is fail-closed:
// (1) the path components are re-checked (no untrusted symlink), the directory is still the pinned inode and its
// canonical path is unchanged; (2) the temp file's inode is recorded right after exclusive creation and must still be
// found in the re-verified directory; (3) publishing uses link/rename FROM that temp path, so if the directory path is
// swapped after verification the source no longer resolves (ENOENT) and nothing is created or replaced elsewhere;
// (4) after publishing, the directory and the published inode are verified again.
const sameInode = (a, b) => a && b && a.dev === b.dev && a.ino === b.ino;
async function verifyPinned(pin, fs) {
  const changed = new CaptureError('directory_changed');
  try { await checkComponents(pin.directory, pin.root, fs); } catch { throw changed; }
  let stat;
  let real;
  try { stat = await fs.lstat(pin.directory); real = await fs.realpath(pin.directory); } catch { throw changed; }
  if (stat.isSymbolicLink() || !stat.isDirectory() || !sameInode(stat, pin) || real !== pin.directory) throw changed;
}
async function inodeAt(file, fs) {
  try { return await fs.lstat(file); } catch { return null; }
}

async function writeCapture(pin, id, data, { overwrite, suite, fs, secrets }) {
  validateCaptureId(id);
  const clean = suite === 'rx' ? sanitizeRx(data, secrets) : sanitizeTranscript(data, { secrets });
  if (suite !== 'rx' && clean.id !== id) throw new CaptureError('invalid_transcript');
  const content = `${JSON.stringify(clean, null, 2)}\n`;
  if (Buffer.byteLength(content) > MAX_CAPTURE_BYTES) throw new CaptureError('too_large');
  const directory = pin.directory;
  const file = path.join(directory, `${id}.json`);
  await verifyPinned(pin, fs);
  await refuseUnsafeTarget(file, overwrite, fs);
  const temp = path.join(directory, `.${id}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`);
  let handle;
  let tempNode = null;
  let published = false;
  try {
    handle = await fs.open(temp, 'wx', 0o644);
    tempNode = await inodeAt(temp, fs); // the inode we just created, wherever the path resolved
    await verifyPinned(pin, fs);
    if (!tempNode?.isFile?.() || !sameInode(await inodeAt(temp, fs), tempNode)) throw new CaptureError('directory_changed');
    await handle.writeFile(content);
    await handle.sync();
    await handle.close();
    handle = null;
    await verifyPinned(pin, fs);
    if (!sameInode(await inodeAt(temp, fs), tempNode)) throw new CaptureError('directory_changed');
    if (overwrite) {
      await refuseUnsafeTarget(file, true, fs);
      await fs.rename(temp, file); // atomic replace from the verified temp path; never writes through a link
    } else {
      await fs.link(temp, file); // atomic create-if-absent: EEXIST when any other writer got there first
    }
    published = true;
    await verifyPinned(pin, fs);
    if (!sameInode(await inodeAt(file, fs), tempNode)) throw new CaptureError('directory_changed');
    return file;
  } catch (error) {
    if (error instanceof CaptureError) throw error;
    // A publish/write failure caused by a moved directory is reported as such.
    try { await verifyPinned(pin, fs); } catch (changed) { throw changed; }
    if (error?.code === 'EEXIST') throw new CaptureError('exists');
    throw new CaptureError('write_failed');
  } finally {
    await handle?.close().catch(() => {});
    // Remove only our own temp inode (a swapped path never makes us delete someone else's file).
    if (!(published && overwrite) && tempNode && sameInode(await inodeAt(temp, fs), tempNode)) await fs.unlink(temp).catch(() => {});
  }
}
async function refuseUnsafeTarget(file, overwrite, fs) {
  let stat;
  try { stat = await fs.lstat(file); } catch (error) { if (isMissing(error)) return; throw new CaptureError('write_failed'); }
  if (!overwrite) throw new CaptureError('exists');
  if (stat.isSymbolicLink()) throw new CaptureError('symlink_refused');
  if (!stat.isFile()) throw new CaptureError('not_file');
}
