// Also injected into the page's main world, so this function must be self-contained.
export function nativeUpdateButton(): { element: HTMLElement; count?: number } | undefined {
  const primary = document.querySelector('[data-testid="primaryColumn"], [data-capybara-feed]') ?? document.querySelector('main')
  if (!primary) return
  const pattern = /^(?:(?:show|see|load|view)\s+(?:[\d,]+\+?\s+)?(?:new\s+)?(?:posts?|tweets?)|(?:查看|顯示|显示|加载|展示|有|还有)?\s*(?:[\d,]+\+?\s*(?:条|條|則|篇|个|個)?\s*)?(?:最新|新)?(?:推文|帖子?|貼文|内容|文章|贴文))(?:更新)?$/i
  for (const element of primary.querySelectorAll<HTMLElement>('[data-testid="ScrollToTopButton"],button,[role="button"],[role="status"] a')) {
    if (element.closest('article,[role="article"],[role="dialog"],[role="menu"],nav,[role="tablist"]') || !element.getClientRects().length) continue
    let matched = false
    for (const raw of [element.textContent, element.getAttribute('aria-label'), element.getAttribute('title')]) {
      const label = raw?.trim().replace(/\s+/g, ' ')
      if (!label || !pattern.test(label) || !/\d|新|new/i.test(label)) continue
      matched = true
      const count = Number(label.replaceAll(',', '').match(/\d+/)?.[0])
      if (Number.isSafeInteger(count) && count > 0) return { element, count }
    }
    if (matched) return { element }
  }
}
