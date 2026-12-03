import { randomBytes } from 'node:crypto';
import { lstatSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import type { Stats } from 'node:fs';
import { basename, dirname, extname, resolve } from 'node:path';
import type { CommandInput } from '../args.ts';
import { flag, onePositional, optString, reqString } from '../args.ts';
import type { AttachmentOut } from '../backend.ts';
import { apiError, usageError } from '../errors.ts';
import type { Context } from './context.ts';

// The size spoolwire accepts for one file: a bigger one is refused here, before the upload.
const MAX_FILE_BYTES = 25 * 1024 * 1024;

const CONTENT_TYPES: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.pdf': 'application/pdf',
  '.txt': 'text/plain',
  '.md': 'text/markdown',
  '.json': 'application/json',
  '.csv': 'text/csv',
  '.log': 'text/plain',
  '.zip': 'application/zip',
};

function contentTypeOf(name: string): string {
  return CONTENT_TYPES[extname(name).toLowerCase()] ?? 'application/octet-stream';
}

function readUpload(path: string): Uint8Array {
  let stats: Stats;
  try {
    stats = statSync(path);
  } catch {
    throw usageError(`Cannot read file ${path}`, 'Check the path given to --file');
  }
  if (!stats.isFile()) throw usageError(`${path} is not a file`, 'Pass the path of the file to attach with --file');
  const { size } = stats;
  if (size === 0) throw usageError(`${path} is empty`, 'spoolwire does not accept empty files');
  if (size > MAX_FILE_BYTES) throw usageError(`${path} is larger than 25 MB`, 'spoolwire accepts files up to 25 MB');
  try {
    return readFileSync(path);
  } catch {
    throw usageError(`Cannot read file ${path}`, 'Check the path given to --file');
  }
}

function isFolder(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

export async function addAttachment(ctx: Context, input: CommandInput): Promise<AttachmentOut> {
  const taskId = onePositional(input, 'task id');
  const path = reqString(input.values, 'file');
  const name = optString(input.values, 'name') ?? basename(path);
  const commentId = optString(input.values, 'comment');
  const bytes = readUpload(path);
  return ctx.backend.addAttachment(taskId, { name, contentType: contentTypeOf(name), bytes }, commentId);
}

export async function listAttachments(ctx: Context, input: CommandInput): Promise<AttachmentOut[]> {
  return ctx.backend.listAttachments(onePositional(input, 'task id'));
}

export async function getAttachment(ctx: Context, input: CommandInput): Promise<{ id: string; name: string; path: string; size: number }> {
  const attachmentId = onePositional(input, 'attachment id');
  const path = resolve(reqString(input.values, 'output'));
  const folder = dirname(path);
  if (!isFolder(folder)) throw usageError(`The folder ${folder} does not exist`, 'Create it first: taskwire does not create folders');
  const force = flag(input.values, 'force');
  checkOutput(path, force);
  const { attachment, bytes } = await ctx.backend.downloadAttachment(attachmentId);
  writeOutput(path, bytes, force);
  return { id: attachment.id, name: attachment.name, path, size: bytes.length };
}

// Refuses, before any request, an output that would not be a plain new file (or a plain file to replace with --force).
function checkOutput(path: string, force: boolean): void {
  let stats: Stats;
  try {
    stats = lstatSync(path);
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return;
    throw usageError(`Cannot use ${path}`, error instanceof Error ? error.message : undefined);
  }
  if (!force) throw usageError(`${path} already exists`, 'Pass another --output, or --force to replace the file');
  if (stats.isSymbolicLink()) throw usageError(`${path} is a symbolic link`, 'Pass the path of the file itself');
  if (stats.isDirectory()) throw usageError(`${path} is a folder: pass a file path`);
}

function errorCode(error: unknown): string | undefined {
  return error instanceof Error && 'code' in error && typeof error.code === 'string' ? error.code : undefined;
}

// Without --force "wx" fails if the file appeared since the check. With --force the bytes go to a temporary
// file that is renamed over the target, so a failed write keeps the old file.
function writeOutput(path: string, bytes: Uint8Array, force: boolean): void {
  const target = force ? `${path}.${randomBytes(6).toString('hex')}.tmp` : path;
  try {
    writeFileSync(target, bytes, { flag: 'wx' });
    if (force) renameSync(target, path);
  } catch (error) {
    if (force) rmSync(target, { force: true });
    const code = errorCode(error);
    const reason = error instanceof Error ? error.message : String(error);
    if (code === 'EEXIST') throw usageError(`${path} already exists`, 'Pass another --output, or --force to replace the file');
    if (code === 'EACCES' || code === 'EISDIR' || code === 'ENOTDIR') throw usageError(`Cannot write ${path}`, reason);
    throw apiError(`Cannot write ${path}: ${reason}`, 'Check the free space and the permissions of the folder, then retry');
  }
}

export async function deleteAttachment(ctx: Context, input: CommandInput): Promise<{ deleted: string; name: string }> {
  if (!flag(input.values, 'yes')) {
    throw usageError('Refusing to delete an attachment without --yes', 'Deleting is permanent: download the file first if you may need it');
  }
  return ctx.backend.deleteAttachment(onePositional(input, 'attachment id'));
}
