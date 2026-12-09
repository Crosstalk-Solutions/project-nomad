import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { KIWIX_THEME_ENV, KIWIX_THEME_ENV_NAME } from '../../constants/kiwix.js'

/** Bundled into the image from install/kiwix-theme (see Dockerfile). */
export const KIWIX_THEME_ASSET_DIR = 'assets/kiwix-theme'
export const KIWIX_THEME_FILES = ['polyfills.js', 'resources.list'] as const

/**
 * Copy the bundled Kiwix theme files into `destDir`, rewriting only files whose content
 * differs so a NOMAD update ships theme changes without touching unchanged files.
 * Returns the names of the files written.
 */
export async function syncKiwixTheme(srcDir: string, destDir: string): Promise<string[]> {
  await mkdir(destDir, { recursive: true })
  const written: string[] = []
  for (const name of KIWIX_THEME_FILES) {
    const want = await readFile(join(srcDir, name))
    const have = await readFile(join(destDir, name)).catch(() => null)
    if (have && have.equals(want)) continue
    await writeFile(join(destDir, name), want)
    written.push(name)
  }
  return written
}

/**
 * Add the theme's env var to a Kiwix container env list if it is missing. An existing
 * value is kept, so someone who points Kiwix at their own customizations keeps them.
 */
export function withKiwixThemeEnv(env: string[]): string[] {
  if (env.some((e) => e.startsWith(`${KIWIX_THEME_ENV_NAME}=`))) return env
  return [...env, KIWIX_THEME_ENV]
}
