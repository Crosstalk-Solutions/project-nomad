export interface SharedJsonPage {
  title: string
  path: string
}

export interface SharedJsonArticle {
  htmlBody: string
  title: string
  path: string
}

const PAGE_CONTENT_PATH = /^content\/page_content_([^/]+)\.json$/

export function getSharedJsonPageId(entryPath: string): string | null {
  const match = PAGE_CONTENT_PATH.exec(entryPath)
  return match ? match[1] : null
}

export function parseSharedJsonPages(raw: string): Map<string, SharedJsonPage> | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return null
  }

  if (!isRecord(parsed) || !Array.isArray(parsed.pages)) return null

  const pages = new Map<string, SharedJsonPage>()
  for (const candidate of parsed.pages) {
    if (!isRecord(candidate)) continue
    const id =
      typeof candidate.id === 'string'
        ? candidate.id
        : typeof candidate.id === 'number'
          ? String(candidate.id)
          : ''
    if (!id) continue

    pages.set(id, {
      title: typeof candidate.title === 'string' ? candidate.title : '',
      path: typeof candidate.path === 'string' ? candidate.path : '',
    })
  }

  return pages
}

export function readSharedJsonArticle(
  raw: string,
  entryPath: string,
  entryTitle: string,
  pages: Map<string, SharedJsonPage>
): SharedJsonArticle {
  const pageId = getSharedJsonPageId(entryPath)
  const page = pageId ? pages.get(pageId) : undefined
  let htmlBody = ''

  try {
    const parsed: unknown = JSON.parse(raw)
    if (isRecord(parsed) && typeof parsed.htmlBody === 'string') {
      htmlBody = parsed.htmlBody
    }
  } catch {}

  return {
    htmlBody,
    title: page?.title || entryTitle || entryPath,
    path: page?.path || entryPath,
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
