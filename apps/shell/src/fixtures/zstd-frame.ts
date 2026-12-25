import { readFileSync } from "node:fs"
import { constants, zstdCompressSync } from "node:zlib"

/** A file's zstd frame for a test's patch (`makePatch`); a release compresses with the `zstd` tool. */
export const zstdFrame = (file: string, dictionary: string | undefined) => {
	const bytes = readFileSync(file)
	return zstdCompressSync(bytes, {
		pledgedSrcSize: bytes.length,
		params: { [constants.ZSTD_c_compressionLevel]: 19, [constants.ZSTD_c_windowLog]: 24 },
		...(dictionary !== undefined && { dictionary: readFileSync(dictionary) }),
	})
}
