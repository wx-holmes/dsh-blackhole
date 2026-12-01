// base：图块库（公共程序只存一份）
export {
  defaultArchiveRoot,
  defaultStateRoot,
  archivePath,
  pendingPath,
  archivePathWithOrdinal,
} from './paths.js';
export { sha256, rangeHash, contentHash, idempotencyKey } from './hash.js';
