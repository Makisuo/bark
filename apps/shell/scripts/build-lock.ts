/**
 * One build at a time in a checkout, by a lock the operating system holds for this process: `flock` on an
 * open file on macOS and Linux, `LockFileEx` on Windows. The lock goes with the file's descriptor, so it is
 * given back however the process ends (an exit, a crash, a signal), and nothing is left for the next build
 * to judge stale: no process id is kept, so none can be mistaken for another process that reused it.
 */
import { dlopen, FFIType, ptr } from "bun:ffi"
import { closeSync, openSync } from "node:fs"

/** A lock taken: `release` gives it back before the process ends, which ending it does anyway. */
export interface BuildLock {
	readonly release: () => void
}

const LOCK_EX = 2
const LOCK_NB = 4
const LOCK_UN = 8

/** `flock(2)` from the C library, on macOS and Linux. Without `waiting`, a lock held elsewhere is none. */
function posixLock(path: string, waiting: () => void): BuildLock
function posixLock(path: string): BuildLock | undefined
function posixLock(path: string, waiting?: () => void): BuildLock | undefined {
	const libc = dlopen(process.platform === "darwin" ? "/usr/lib/libSystem.B.dylib" : "libc.so.6", {
		flock: { args: [FFIType.i32, FFIType.i32], returns: FFIType.i32 },
	})
	// Held open for as long as the lock is: closing the descriptor, or the process ending, gives it back.
	// A lock only tried is another checkout's: its file is opened to read, so it is never made or written.
	const fd = openSync(path, waiting ? "a" : "r")
	if (libc.symbols.flock(fd, LOCK_EX | LOCK_NB) !== 0) {
		if (!waiting) {
			closeSync(fd)
			libc.close()
			return undefined
		}
		waiting()
		// Blocks until the build holding it ends or gives it back.
		if (libc.symbols.flock(fd, LOCK_EX) !== 0) {
			closeSync(fd)
			throw new Error("Could not lock " + path)
		}
	}
	let held = true
	return {
		release: () => {
			if (!held) return
			held = false
			libc.symbols.flock(fd, LOCK_UN)
			closeSync(fd)
			libc.close()
		},
	}
}

const GENERIC_READ_WRITE = 0x80000000 | 0x40000000
const FILE_SHARE_READ_WRITE = 0x1 | 0x2
const OPEN_ALWAYS = 4
const FILE_ATTRIBUTE_NORMAL = 0x80
const LOCKFILE_EXCLUSIVE_LOCK = 0x2
const LOCKFILE_FAIL_IMMEDIATELY = 0x1
const INVALID_HANDLE_VALUE = -1

/** `LockFileEx` on a handle of the file's own, on Windows. */
const windowsLock = (path: string, waiting: () => void): BuildLock => {
	const kernel32 = dlopen("kernel32.dll", {
		CreateFileW: {
			args: [FFIType.ptr, FFIType.u32, FFIType.u32, FFIType.ptr, FFIType.u32, FFIType.u32, FFIType.ptr],
			returns: FFIType.i64,
		},
		LockFileEx: {
			args: [FFIType.i64, FFIType.u32, FFIType.u32, FFIType.u32, FFIType.u32, FFIType.ptr],
			returns: FFIType.i32,
		},
		UnlockFileEx: {
			args: [FFIType.i64, FFIType.u32, FFIType.u32, FFIType.u32, FFIType.ptr],
			returns: FFIType.i32,
		},
		CloseHandle: { args: [FFIType.i64], returns: FFIType.i32 },
	})
	const wide = Buffer.from(path + "\0", "utf16le")
	const handle = kernel32.symbols.CreateFileW(
		ptr(wide),
		GENERIC_READ_WRITE,
		FILE_SHARE_READ_WRITE,
		null,
		OPEN_ALWAYS,
		FILE_ATTRIBUTE_NORMAL,
		null,
	)
	if (Number(handle) === INVALID_HANDLE_VALUE) throw new Error("Could not open " + path)
	// An OVERLAPPED, zeroed: the lock is on the file's first byte.
	const overlapped = new Uint8Array(32)
	const lock = (flags: number) => kernel32.symbols.LockFileEx(handle, flags, 0, 1, 0, ptr(overlapped)) !== 0
	if (!lock(LOCKFILE_EXCLUSIVE_LOCK | LOCKFILE_FAIL_IMMEDIATELY)) {
		waiting()
		if (!lock(LOCKFILE_EXCLUSIVE_LOCK)) {
			kernel32.symbols.CloseHandle(handle)
			throw new Error("Could not lock " + path)
		}
	}
	let held = true
	return {
		release: () => {
			if (!held) return
			held = false
			kernel32.symbols.UnlockFileEx(handle, 0, 1, 0, ptr(overlapped))
			kernel32.symbols.CloseHandle(handle)
			kernel32.close()
		},
	}
}

/**
 * Takes the lock on `path` (made if it is not there), waiting for whichever process holds it; `waiting`
 * is called once, before a wait.
 */
export const takeBuildLock = (path: string, waiting: () => void): BuildLock =>
	process.platform === "win32" ? windowsLock(path, waiting) : posixLock(path, waiting)

/** Takes the lock on `path`, a file that is there, if no process holds it. On macOS and Linux only. */
export const tryBuildLock = (path: string): BuildLock | undefined => posixLock(path)
