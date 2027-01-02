(() => {
  if (window.__wdInjected) {
    window.__wdMount && window.__wdMount()
    return
  }
  window.__wdInjected = true

  const TEXT = {
    'zh-CN': { group: '本地功能', live: '实时战绩', replay: '回放分析' },
    'zh-TW': { group: '本地功能', live: '即時戰績', replay: '回放分析' },
    en: { group: 'Local', live: 'Live stats', replay: 'Replay analysis' },
    ja: { group: 'ローカル機能', live: 'リアルタイム戦績', replay: 'リプレイ分析' },
    ko: { group: '로컬 기능', live: '실시간 전적', replay: '리플레이 분석' }
  }

  function labels() {
    const lang = (document.documentElement.lang || 'zh-CN').toLowerCase()
    if (lang.startsWith('zh-tw') || lang.startsWith('zh-hk')) return TEXT['zh-TW']
    if (lang.startsWith('en')) return TEXT.en
    if (lang.startsWith('ja')) return TEXT.ja
    if (lang.startsWith('ko')) return TEXT.ko
    return TEXT['zh-CN']
  }

  function icon(kind) {
    if (kind === 'live') {
      return '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M4 19V9"/><path d="M10 19V5"/><path d="M16 19v-7"/><path d="M22 19H2"/></svg>'
    }
    return '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><circle cx="12" cy="12" r="8"/><path d="M10 9.5v5l4.5-2.5z" fill="currentColor" stroke="none"/></svg>'
  }

  function host() {
    return document.querySelector('.mn-drawer .mn-nav')
      || document.querySelector('.app-sidebar .sidebar-nav')
      || document.querySelector('.app-sidebar nav')
      || document.querySelector('.app-sidebar')
  }

  function item(kind, text) {
    const btn = document.createElement('button')
    btn.type = 'button'
    btn.className = 'sidebar-item wd-local-item'
    btn.dataset.kind = kind
    btn.innerHTML = '<span class="sidebar-icon">' + icon(kind) + '</span><span class="sidebar-label"></span>'
    btn.querySelector('.sidebar-label').textContent = text
    btn.addEventListener('click', (event) => {
      event.preventDefault()
      event.stopPropagation()
      const inDrawer = !!btn.closest('.mn-drawer')
      if (inDrawer) {
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
      }
      if (window.wowsDesktop && window.wowsDesktop.openLocal) window.wowsDesktop.openLocal(kind)
    })
    return btn
  }

  function build() {
    const text = labels()
    const group = document.createElement('div')
    group.id = 'wd-local'
    group.className = 'nav-group nav-group--local'
    const title = document.createElement('div')
    title.className = 'nav-group-title'
    title.textContent = text.group
    const items = document.createElement('div')
    items.className = 'nav-group-items'
    items.appendChild(item('live', text.live))
    items.appendChild(item('replay', text.replay))
    group.appendChild(title)
    group.appendChild(items)
    return group
  }

  function mount() {
    const target = host()
    if (!target) {
      console.warn('[wows-desktop] 没有找到左侧菜单，未加入本地功能入口')
      return
    }
    let group = document.getElementById('wd-local')
    if (!group) group = build()
    if (group.parentElement !== target) target.appendChild(group)
    const text = labels()
    const title = group.querySelector('.nav-group-title')
    if (title) title.textContent = text.group
    const live = group.querySelector('[data-kind="live"] .sidebar-label')
    const replay = group.querySelector('[data-kind="replay"] .sidebar-label')
    if (live) live.textContent = text.live
    if (replay) replay.textContent = text.replay
    reportRect()
  }

  function contentRect() {
    const el = document.querySelector('.app-body') || document.querySelector('.app-content') || document.querySelector('main')
    if (!el) return null
    const r = el.getBoundingClientRect()
    return { x: r.left, y: r.top, width: r.width, height: r.height }
  }

  function reportRect() {
    const rect = contentRect()
    if (rect && window.wowsDesktop && window.wowsDesktop.reportRect) window.wowsDesktop.reportRect(rect)
  }

  function setActive(kind) {
    document.documentElement.classList.toggle('wd-local-on', !!kind)
    document.querySelectorAll('.wd-local-item').forEach((el) => {
      el.classList.toggle('sidebar-item--active', !!kind && el.dataset.kind === kind)
    })
  }

  window.__wdMount = mount

  document.addEventListener('click', (event) => {
    const itemEl = event.target && event.target.closest && event.target.closest('.sidebar-item, .sidebar-nav a, .mn-nav a')
    if (!itemEl || itemEl.classList.contains('wd-local-item')) return
    if (window.wowsDesktop && window.wowsDesktop.closeLocal) window.wowsDesktop.closeLocal()
  }, true)

  window.addEventListener('resize', () => { mount() })
  window.addEventListener('hashchange', () => {
    if (window.wowsDesktop && window.wowsDesktop.closeLocal) window.wowsDesktop.closeLocal()
  })

  const observer = new MutationObserver(() => {
    if (mount.timer) return
    mount.timer = requestAnimationFrame(() => {
      mount.timer = 0
      mount()
    })
  })
  observer.observe(document.body, { childList: true, subtree: true })

  if (window.wowsDesktop && window.wowsDesktop.onLocalState) {
    window.wowsDesktop.onLocalState((state) => setActive(state && state.visible ? state.kind : ''))
  }

  mount()
})()
