/** One-time downloads into the model cache: size-capped, checked against a SHA-256, written atomically. */
import { createHash } from 'node:crypto'
import { mkdir, rename, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'

export type Download = (url: string, maxBytes: number) => Promise<Buffer>

const retryableStatus = (status: number) => status === 408 || status === 429 || status >= 500
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

export const download: Download = async (url, maxBytes) => {
  let error: unknown
  for (let attempt = 0; attempt < 3; attempt++) {
    let response: Response
    try {
      response = await fetch(url)
    } catch (cause) {
      error = cause
      if (attempt < 2) await wait(250 * (attempt + 1))
      continue
    }
    if (!response.ok) {
      error = new Error(`HTTP ${response.status}`)
      if (!retryableStatus(response.status)) throw error
    } else {
      const length = Number(response.headers.get('content-length') ?? 0)
      if (length > maxBytes) throw new Error(`the file is ${length} bytes, over the ${maxBytes}-byte limit`)
      try {
        return Buffer.from(await response.arrayBuffer())
      } catch (cause) {
        error = cause
      }
    }
    if (attempt < 2) await wait(250 * (attempt + 1))
  }
  throw error
}

export const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')

/** Downloads `url` and refuses anything but the expected file. */
export async function fetchVerified(url: string, expectedSha256: string, maxBytes: number, fetchBytes: Download): Promise<Buffer> {
  const bytes = await fetchBytes(url, maxBytes)
  if (sha256(bytes) !== expectedSha256) throw new Error(`the file at ${url} is not the expected one (SHA-256 mismatch)`)
  return bytes
}

/** Writes beside the target first, so a crash never leaves a half-written file under the real name. */
export async function writeAtomically(path: string, bytes: Uint8Array): Promise<void> {
  await mkdir(dirname(path), { recursive: true })
  await writeFile(`${path}.part`, bytes)
  await rename(`${path}.part`, path)
}
