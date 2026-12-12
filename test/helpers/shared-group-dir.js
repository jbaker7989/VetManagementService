// Bind-mount fixture for Docker tests that the image's non-root `node` user must write.
//
// Linux bind mounts keep host ownership: a CI runner's directory (e.g. 1001:118, mode 0755) is
// read-only to the container's `node` user (1000:1000), so the app can never create its SQLite
// authority there. Docker Desktop on macOS hides this by mapping file ownership. Instead of making
// the fixture world-writable or changing the container's user, share the directory's own group:
// mode 2770 (setgid keeps new files in that group) plus `--group-add <gid>` on `docker run`.
// The host test process remains the owner, so it can repair data files and clean up files the
// container created; nobody outside the owner and that group gets access.
import { chmod, mkdir, stat, writeFile } from "node:fs/promises";
import path from "node:path";

export async function createSharedGroupDir(dir) {
  await mkdir(dir); // fails with EEXIST rather than adopting a directory with unknown permissions
  await chmod(dir, 0o2770);
  const { gid } = await stat(dir);
  return { dir, gid, runArgs: ["--group-add", String(gid)] };
}

export async function writeSharedGroupFile(fixture, name, content) {
  const file = path.join(fixture.dir, name);
  await writeFile(file, content, { mode: 0o660 });
  await chmod(file, 0o660); // explicit: writeFile's mode is filtered by the process umask
  return file;
}
