import { cp, mkdir } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';

async function copyFileToDist(filePath) {
  const sourcePath = resolve(filePath);
  const destinationPath = resolve('dist', filePath);
  await mkdir(dirname(destinationPath), { recursive: true });
  await cp(sourcePath, destinationPath, { recursive: false });
}

async function copyDirectoryToDist(directoryPath) {
  const sourcePath = resolve(directoryPath);
  const destinationPath = resolve('dist', directoryPath);
  await mkdir(dirname(destinationPath), { recursive: true });
  await cp(sourcePath, destinationPath, { recursive: true });
}

await copyFileToDist('manifest.json');
await copyDirectoryToDist('src/background');
await copyDirectoryToDist('src/icons');
