import { ipcRenderer } from 'electron'

// This preload belongs only to the modal. Leave X in charge of the conversation,
// virtual list, media player and interactive menus. No DOM cloning or polling.
const css = `
  html { overflow-x: hidden !important; overscroll-behavior: contain; }
  body { min-width: 0 !important; margin: 0 !important; }

  /* Hide the navigation branch, not just its icons. X currently uses two
     nested grids, while older versions put both columns under main. */
  :is(header[role="banner"], nav:has(a[href="/home"]), [data-testid="AppTabBar_Home_Link"]),
  div:has(nav a[href="/home"]):not(:has(main, [role="main"])),
  [data-testid="sidebarColumn"], main + aside, aside[role="complementary"],
  :is(form, div)[role="search"], [data-testid="SearchBox_Search_Input"],
  :is(a, button)[aria-label="Search" i], :is(a, button)[aria-label="搜索"],
  [data-testid="DMDrawer"], [data-testid="GrokDrawer"],
  :is(button, [role="button"]):is([aria-label*="Grok" i], [data-testid*="Grok"]),
  body > div:has(:is(button,[role="button"]):is([aria-label*="Grok" i], [aria-label="聊天"],
    [aria-label="Chat" i], [aria-label="私信"], [aria-label="Messages" i],
    [data-testid*="GrokDrawer"], [data-testid*="DMDrawer"])):not(:has(main, [role="main"], [role="dialog"], article)) {
    display: none !important;
  }

  body div:has(> main), body div:has(> div > main),
  body div:has(> [role="main"]), body div:has(> div > [role="main"]),
  main div:has([data-testid="primaryColumn"]),
  main, [role="main"], [data-testid="primaryColumn"] {
    grid-template-columns: minmax(0, 1fr) !important;
    grid-column: 1 !important;
    box-sizing: border-box !important;
    min-inline-size: 0 !important;
    max-inline-size: none !important;
    inline-size: 100% !important;
    flex-basis: auto !important;
    margin-inline: 0 !important;
    padding-inline: 0 !important;
    border-inline: 0 !important;
  }
  /* The modal already has a title and close control. Keep the native back
     button when a reply or profile has been opened inside the conversation. */
  html[data-original-root] main > div > div:first-child:has(~ section):has(button):not(:has(article)),
  html[data-original-root] [data-testid="primaryColumn"] > div:has([data-testid="app-bar-back"]):not(:has(article)) {
    display: none !important;
  }
`

if (process.isMainFrame && ['https://x.com', 'https://www.x.com'].includes(location.origin)) {
  const initial = location.pathname
  const updateRoute = () => document.documentElement.toggleAttribute('data-original-root', location.pathname === initial)
  document.addEventListener('DOMContentLoaded', () => {
    const sheet = new CSSStyleSheet()
    sheet.replaceSync(css)
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet]
    updateRoute()
    const navigation = (window as Window & { navigation?: EventTarget }).navigation
    navigation?.addEventListener('currententrychange', updateRoute)
    ipcRenderer.send('x-original:ready')
  }, { once: true })

  window.addEventListener('keydown', event => {
    if (!event.isTrusted || event.key !== 'Escape' || event.repeat || event.isComposing ||
        event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
    // An Escape inside a native lightbox, menu or fullscreen video belongs to X.
    const layers = document.querySelectorAll('dialog[open], [role="dialog"], [role="menu"], [role="listbox"]')
    if (document.fullscreenElement || [...layers].some(layer => layer.getClientRects().length)) return
    event.preventDefault()
    event.stopImmediatePropagation()
    ipcRenderer.send('x-original:escape')
  }, true)
}
