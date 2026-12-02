export const discoveryFlags = {
  publicFeed: import.meta.env.DEV && import.meta.env.VITE_DASICHATDA_PUBLIC_DISCOVERY === 'true',
  recentViews: import.meta.env.DEV && import.meta.env.VITE_DASICHATDA_RECENT_VIEWS === 'true',
  detailClues: import.meta.env.DEV && import.meta.env.VITE_DASICHATDA_DETAIL_CLUES === 'true',
  personal: import.meta.env.DEV && import.meta.env.VITE_DASICHATDA_PERSONAL_DISCOVERY === 'true',
}
