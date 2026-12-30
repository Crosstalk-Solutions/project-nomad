export const LINK_TILE_CATEGORIES = ['tools', 'library'] as const
export type DashboardCategory = (typeof LINK_TILE_CATEGORIES)[number]

/** Group Supply Depot categories and user links without changing the catalog or access rules. */
export function dashboardCategory(category?: string | null): DashboardCategory {
  switch (category?.toLowerCase()) {
    case 'education':
    case 'media':
    case 'library':
      return 'library'
    default:
      // Includes older links stored as "Links" and services without a category.
      return 'tools'
  }
}
