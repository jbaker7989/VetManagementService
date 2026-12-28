// Node preload. Record destination paths before operations that could partially
// write and fail. The append fd uses kernel buffering and one O_APPEND write per
// line, so concurrent test workers can share the log, even if a child is killed.
import fs from "node:fs";
import promises from "node:fs/promises";
import childProcess from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { canonicalPath } from "./fsWritePaths.js";

const recordFile = process.env.VET_FS_RECORD;
if (recordFile) install(path.resolve(recordFile));

function wrap(object, name, apply) {
  if (typeof object[name] === "function") object[name] = new Proxy(object[name], { apply });
}

function install(log) {
  const fd = fs.openSync(log, "a", 0o600);
  const append = fs.writeSync;
  const tracked = new Map();
  const handlePrototypes = new WeakSet();
  const writeFlags = fs.constants.O_WRONLY | fs.constants.O_RDWR | fs.constants.O_CREAT |
    fs.constants.O_TRUNC | fs.constants.O_APPEND;
  const logPath = canonicalPath(log);

  function location(input, followLeaf = true) {
    if (Number.isInteger(input)) return tracked.get(input);
    try {
      if (Number.isInteger(input?.fd)) return tracked.get(input.fd);
      if (input instanceof URL) input = fileURLToPath(input);
      if (Buffer.isBuffer(input)) input = input.toString();
      if (typeof input !== "string" || !input || input.includes("\0")) return;
      const absolute = path.isAbsolute(input) ? input : `${process.cwd()}${path.sep}${input}`;
      return { path: path.normalize(absolute), realPath: canonicalPath(absolute, { followLeaf }) };
    } catch {
      // Leave argument validation and errors to the original API.
    }
  }

  function emit(operation, target) {
    if (target && target.realPath !== logPath) append(fd, `${JSON.stringify({ operation, ...target })}\n`);
  }

  // The keys are argument indexes. Following the leaf is only appropriate for
  // operations that can modify a symlink's referent.
  const mutations = {
    writeFile: [[0, true]], appendFile: [[0, true]], write: [[0, true]], writev: [[0, true]],
    truncate: [[0, true]], ftruncate: [[0, true]], chmod: [[0, true]], fchmod: [[0, true]], lchmod: [[0, false]],
    chown: [[0, true]], fchown: [[0, true]], lchown: [[0, false]], utimes: [[0, true]], futimes: [[0, true]], lutimes: [[0, false]],
    mkdir: [[0, false]], rmdir: [[0, false]], rm: [[0, false]], unlink: [[0, false]],
    copyFile: [[1, true]],
    link: [[1, false]], symlink: [[1, false]],
  };
  for (const [name, destinations] of Object.entries(mutations)) {
    for (const [api, operation] of [[fs, name], [fs, `${name}Sync`], [promises, name]]) {
      wrap(api, operation, (original, receiver, args) => {
        for (const [index, followLeaf] of destinations) emit(operation, location(args[index], followLeaf));
        return Reflect.apply(original, receiver, args);
      });
    }
  }

  // Recursive cp can descend through a symlink below its destination. Observe
  // each destination selected by Node's filter while preserving that filter's result.
  for (const [api, name] of [[fs, "cp"], [fs, "cpSync"], [promises, "cp"]]) {
    wrap(api, name, (original, receiver, args) => {
      if (api === fs && name === "cp" && typeof args[2] === "function") args.splice(2, 0, undefined);
      const options = args[2];
      if (options !== undefined && (!options || typeof options !== "object" ||
        (options.filter !== undefined && typeof options.filter !== "function"))) {
        return Reflect.apply(original, receiver, args);
      }
      function recordIfSelected(selected, target) {
        if (selected) emit(name, location(target));
        return selected;
      }
      const filter = options?.filter;
      args[2] = { ...options, filter: name === "cpSync"
        ? function (source, target) { return recordIfSelected(filter ? filter.call(this, source, target) : true, target); }
        : async function (source, target) { return recordIfSelected(filter ? await filter.call(this, source, target) : true, target); } };
      return Reflect.apply(original, receiver, args);
    });
  }

  function observeOpen(args, operation) {
    const target = location(args[0]);
    const flags = args[1];
    if (typeof flags === "number" ? (flags & writeFlags) !== 0 : typeof flags === "string" && /[wa+]/.test(flags)) {
      emit(operation, target);
    }
    return target;
  }

  function withCallback(args, inspect) {
    const index = args.length - 1;
    const callback = args[index];
    if (typeof callback === "function") {
      args[index] = function (...results) {
        inspect(...results);
        return Reflect.apply(callback, this, results);
      };
    }
  }

  // Rename is atomic. A failed attempt (for example probing an absent legacy
  // file to migrate) does not change either endpoint.
  function moved(args, operation) {
    const targets = args.slice(0, 2).map((target) => location(target, false));
    return () => { for (const target of targets) emit(operation, target); };
  }
  wrap(fs, "renameSync", (original, receiver, args) => {
    const record = moved(args, "renameSync");
    const result = Reflect.apply(original, receiver, args);
    record();
    return result;
  });
  wrap(fs, "rename", (original, receiver, args) => {
    const record = moved(args, "rename");
    withCallback(args, (error) => { if (!error) record(); });
    return Reflect.apply(original, receiver, args);
  });
  wrap(promises, "rename", async (original, receiver, args) => {
    const record = moved(args, "rename");
    const result = await Reflect.apply(original, receiver, args);
    record();
    return result;
  });

  wrap(fs, "openSync", (original, receiver, args) => {
    const target = observeOpen(args, "openSync");
    const opened = Reflect.apply(original, receiver, args);
    tracked.set(opened, target);
    return opened;
  });
  wrap(fs, "open", (original, receiver, args) => {
    const target = observeOpen(args, "open");
    withCallback(args, (err, opened) => { if (!err) tracked.set(opened, target); });
    return Reflect.apply(original, receiver, args);
  });
  wrap(promises, "open", async (original, receiver, args) => {
    const target = observeOpen(args, "open");
    const handle = await Reflect.apply(original, receiver, args);
    const opened = handle.fd;
    tracked.set(opened, target);
    handle.once("close", () => { if (tracked.get(opened) === target) tracked.delete(opened); });
    const prototype = Object.getPrototypeOf(handle);
    if (!handlePrototypes.has(prototype)) {
      handlePrototypes.add(prototype);
      for (const name of ["write", "writev", "writeFile", "appendFile", "truncate", "chmod", "chown", "utimes", "createWriteStream"]) {
        wrap(prototype, name, (method, receiver, args) => {
          emit(`FileHandle.${name}`, tracked.get(receiver.fd));
          return Reflect.apply(method, receiver, args);
        });
      }
    }
    return handle;
  });
  wrap(fs, "closeSync", (original, receiver, args) => {
    const result = Reflect.apply(original, receiver, args);
    tracked.delete(args[0]);
    return result;
  });
  wrap(fs, "close", (original, receiver, args) => {
    const [closing] = args;
    const target = tracked.get(closing);
    withCallback(args, (err) => { if (!err && tracked.get(closing) === target) tracked.delete(closing); });
    return Reflect.apply(original, receiver, args);
  });

  wrap(fs, "mkdtemp", (original, receiver, args) => {
    withCallback(args, (err, directory) => { if (!err) emit("mkdtemp", location(directory)); });
    return Reflect.apply(original, receiver, args);
  });
  for (const name of ["mkdtempSync", "mkdtempDisposableSync"]) {
    wrap(fs, name, (original, receiver, args) => {
      const result = Reflect.apply(original, receiver, args);
      emit(name, location(result.path ?? result));
      return result;
    });
  }
  for (const name of ["mkdtemp", "mkdtempDisposable"]) {
    wrap(promises, name, async (original, receiver, args) => {
      const result = await Reflect.apply(original, receiver, args);
      emit(name, location(result.path ?? result));
      return result;
    });
  }

  const streamTarget = ([file, options]) => location(options?.fd?.fd ?? options?.fd ?? file);
  wrap(fs, "createWriteStream", (original, receiver, args) => {
    emit("createWriteStream", streamTarget(args));
    return Reflect.apply(original, receiver, args);
  });
  const WriteStream = new Proxy(fs.WriteStream, {
    apply(original, receiver, args) {
      emit("WriteStream", streamTarget(args));
      return Reflect.apply(original, receiver, args);
    },
    construct(original, args, newTarget) {
      emit("WriteStream", streamTarget(args));
      return Reflect.construct(original, args, newTarget);
    },
  });
  fs.WriteStream = fs.FileWriteStream = WriteStream;
  preservePreloadInChildren(log);
  syncBuiltinESMExports();
}

// Only instrumentation settings are restored when a test supplies a reduced
// environment. Keep existing preloads and allow a child to use its own log.
function preservePreloadInChildren(log) {
  const option = `--import=${import.meta.url}`;
  const npmCache = process.env.npm_config_cache;
  const nodeOptions = (existing = "") => existing.includes(option) ? existing : `${existing} ${option}`.trim();
  const withRecorder = (env) => ({
    ...env, VET_FS_RECORD: env.VET_FS_RECORD || log, NODE_OPTIONS: nodeOptions(env.NODE_OPTIONS),
    ...(npmCache && { npm_config_cache: env.npm_config_cache || npmCache }),
  });

  // spawn, execFile, exec and fork all reach this async entry point, even when
  // called through a dependency's saved reference to the public functions.
  wrap(childProcess.ChildProcess.prototype, "spawn", (original, receiver, [options]) => {
    if (!Array.isArray(options?.envPairs)) return Reflect.apply(original, receiver, [options]);
    const envPairs = [...options.envPairs];
    const inherited = (key, transform) => {
      const prefix = `${key}=`;
      const index = envPairs.findIndex((entry) => entry.startsWith(prefix));
      const value = index < 0 ? "" : envPairs[index].slice(prefix.length);
      const entry = prefix + transform(value);
      if (index < 0) envPairs.push(entry);
      else envPairs[index] = entry;
    };
    inherited("VET_FS_RECORD", (value) => value || log);
    inherited("NODE_OPTIONS", nodeOptions);
    if (npmCache) inherited("npm_config_cache", (value) => value || npmCache);
    return Reflect.apply(original, receiver, [{ ...options, envPairs }]);
  });

  // The sync APIs reach a different native child process entry point.
  for (const name of ["spawnSync", "execFileSync", "execSync"]) {
    wrap(childProcess, name, (original, receiver, args) => {
      const index = Array.isArray(args[1]) && name !== "execSync" ? 2 : 1;
      const options = args[index];
      if (typeof args[0] === "string" && (options == null || typeof options === "object")) {
        args[index] = { ...options, env: withRecorder(options?.env ?? process.env) };
      }
      return Reflect.apply(original, receiver, args);
    });
  }
}
